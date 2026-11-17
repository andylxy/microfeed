/**
 * D7：名录外第三方 provider 的装配与失败切换（ADR-0077）。
 *
 * 三件事：
 * 1. `buildModels` 把 Workers AI（固定第 1 顺位）+ 库里启用的第三方拼成一个
 *    统一的 `MutableModels`，交给 PiHarness / `callWithFallback` 共用；
 * 2. `isRetryable` 给错误分类：额度耗尽类（429/5xx/超时）才值得换下一家，
 *    密钥/参数错（400/401/403）换哪家都一样；
 * 3. `callWithFallback` 按 priority 顺序遍历，可切错误继续、不可切立即抛、
 *    全失败抛聚合 502。
 *
 * 密钥只按 Secret **名**读 `env[api_key_ref]`，本文件与 store 都不落明文。
 */

import {
  createModels,
  createProvider,
  envApiKeyAuth,
  type Model,
  type MutableModels,
} from "@earendil-works/pi-ai";
import {anthropicMessagesApi} from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import {openAICompletionsApi} from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {createAI} from "agents/models/pi-ai";

import {AppError} from "@/shared/errors";
import {
  PI_PROVIDER_FATAL_STATUS,
  PI_PROVIDER_RETRYABLE_STATUS,
  isSafePiProviderUrl,
} from "@/shared/Pi";
import type {PiAiApiType} from "@/shared/Pi";
import {PI_ERRORS} from "./errors";
import {listAiProviders, recordAiProviderError} from "./store";
import type {PiDb} from "./types";
import type {PiAgentPromptRunner} from "./scheduling";

/**
 * 第三方模型的能力参数没有可靠来源（表里只存 model_id），取保守默认值：
 * 上下文 128k / 单轮 4k / 只收文本 / 成本记 0（不是账单，用量另表统计）。
 */
export const PI_PROVIDER_DEFAULT_CONTEXT_WINDOW = 128_000;
export const PI_PROVIDER_DEFAULT_MAX_TOKENS = 4_096;

/** 切换目标的静态描述；`providerRowId === null` = Workers AI 第 1 顺位。 */
export interface PiModelTarget {
  modelId: string;
  providerRowId: string | null;
  label: string;
}

/** `Models` 的最小可测面：只用来按 id 找 Model 对象，便于测试注入假 registry。 */
export interface PiModelLookup {
  getModels(provider?: string): readonly PiModelRef[];
}

/** 找模型只需要这三个字段；`Model<Api>` 天然满足，测试里给字面量即可。 */
export interface PiModelRef {
  id: string;
  provider: string;
  api: string;
}

export interface PiFallbackOptions<T> {
  db: PiDb;
  ownerUserId: string;
  models: PiModelLookup;
  targets: readonly PiModelTarget[];
  invoke: (model: PiModelRef) => Promise<T>;
}

export interface PiFallbackAttempt {
  label: string;
  error: string;
}

/**
 * 从 env 读 Secret 值（Secrets 是动态名字，`Env` 没有 index signature）。
 * 空串与未定义一律视为「没配」，不把空钥匙发给上游。
 */
export function readProviderSecret(env: unknown, ref: string): string | null {
  const value = (env as Record<string, unknown>)[ref];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** 一行 provider 的可用性缺陷；null = 可用。写入路径与装配路径共用同一判据。 */
export type PiProviderDefect = "base_url_not_https" | "secret_missing";

/**
 * 判一行为什么不可用。两条检查同时用于写入校验与装配复查：
 * 写入拦新错，装配容旧错（行可能是迁移或人工 SQL 写进来的）。
 */
export function providerDefect(
  env: unknown,
  row: {baseUrl: string; apiKeyRef: string},
): PiProviderDefect | null {
  if (!isSafePiProviderUrl(row.baseUrl)) return "base_url_not_https";
  if (readProviderSecret(env, row.apiKeyRef) === null) return "secret_missing";
  return null;
}

function providerApi(apiType: PiAiApiType) {
  return apiType === "anthropic-messages" ? anthropicMessagesApi() : openAICompletionsApi();
}

/**
 * 统一 registry：Workers AI 第 1 顺位 + 库里启用的第三方（priority 升序）。
 *
 * 单行配置坏掉直接抛 `providerConfigInvalid` 500（fast-fail，方案 §6 / §10）：
 * 静默跳过等于降级运行，而缺失的 Secret 是部署侧漏配，必须让管理员看到。
 * 写入与启用路径已先拦一遍，能走到这里的坏行只有「配好之后 Secret 被删」。
 */
export async function buildModels(
  db: PiDb,
  env: Env,
  ownerUserId: string,
): Promise<MutableModels> {
  const models = createModels();
  models.setProvider(createAI({binding: env.AI}).provider);
  // DO 首次打开时 owner 尚未固化（空串）：只用 Workers AI，不查库。
  if (ownerUserId === "") return models;

  const rows = await listAiProviders(db, ownerUserId, {enabledOnly: true});
  for (const row of rows) {
    const defect = providerDefect(env, row);
    if (defect !== null) {
      throw new AppError(PI_ERRORS.providerConfigInvalid, 500, {
        reason: `provider ${row.id}: ${defect}`,
      });
    }
    models.setProvider(createProvider({
      id: row.id,
      name: row.name,
      baseUrl: row.baseUrl,
      auth: {apiKey: envApiKeyAuth(row.apiKeyRef, [row.apiKeyRef])},
      api: providerApi(row.apiType),
      models: [{
        id: row.modelId,
        name: row.modelId,
        api: row.apiType,
        provider: row.id,
        baseUrl: row.baseUrl,
        input: ["text"],
        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
        reasoning: false,
        contextWindow: PI_PROVIDER_DEFAULT_CONTEXT_WINDOW,
        maxTokens: PI_PROVIDER_DEFAULT_MAX_TOKENS,
      }],
    }));
  }
  return models;
}

/** 切换顺序：Workers AI 第 1，其余按 priority、id 升序（store 已排序，这里只追加）。 */
export async function modelTargets(
  db: PiDb,
  env: {PI_MODEL_ID?: string},
  ownerUserId: string,
): Promise<PiModelTarget[]> {
  const targets: PiModelTarget[] = [];
  const primary = env.PI_MODEL_ID;
  if (primary) targets.push({modelId: primary, providerRowId: null, label: "workers-ai"});
  if (ownerUserId === "") return targets;
  const rows = await listAiProviders(db, ownerUserId, {enabledOnly: true});
  for (const row of rows) {
    targets.push({modelId: row.modelId, providerRowId: row.id, label: row.name || row.id});
  }
  return targets;
}

/** HTTP 状态码：错误对象上可能挂 status / statusCode / response.status。 */
export function providerErrorStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const record = error as {status?: unknown; statusCode?: unknown; response?: {status?: unknown}};
  for (const value of [record.status, record.statusCode, record.response?.status]) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

const RETRYABLE_MESSAGE = /timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|network|fetch failed|rate limit|overloaded/iu;

/**
 * 错误分类三档（方案 §6：切换仅限 `PI_PROVIDER_RETRYABLE_STATUS` 与超时/网络）：
 * - `PI_PROVIDER_FATAL_STATUS`（400/401/403）：密钥或参数错，换家也一样 → 不切；
 * - `PI_PROVIDER_RETRYABLE_STATUS`（429/500/502/503/504）或超时/网络：换下一家 → 切；
 * - 其余（含无 status 的未知错误）：保守不切，避免把确定性错误放大成 N 次重试。
 *
 * 5xx 里不在这张表上的码（501 Not Implemented 之类）同样不切：它们指向 provider
 * 端点本身的问题，换一家也只是把同一个错误重放一遍。
 */
export function isRetryable(error: unknown): boolean {
  const status = providerErrorStatus(error);
  if (status !== null) {
    if ((PI_PROVIDER_FATAL_STATUS as readonly number[]).includes(status)) return false;
    if ((PI_PROVIDER_RETRYABLE_STATUS as readonly number[]).includes(status)) return true;
    // 其它 4xx（404/422 之类）都是参数面问题，换家无益。
    if (status < 500) return false;
  }
  // 状态码不在两张表上（501、529 之类）时靠文案兜：网络/超时/overloaded 仍可切。
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return RETRYABLE_MESSAGE.test(message);
}

function errorText(error: unknown): string {
  const status = providerErrorStatus(error);
  const message = error instanceof Error ? error.message : String(error);
  return status === null ? message : `${status} ${message}`;
}

/**
 * 按 targets 顺序调用，返回第一家成功的结果。
 *
 * - 可切错误 → 记 `last_error`（独立 try/catch，写失败不抛）并继续下一家；
 * - 不可切错误 → 立即抛原错误（调用方拿得到原始状态码）；
 * - 全部失败 → 502 `allProvidersFailed`，`reason` 带每家 `label: 错误`。
 */
export async function callWithFallback<T>(options: PiFallbackOptions<T>): Promise<T> {
  const attempts: PiFallbackAttempt[] = [];
  const registry = options.models.getModels();
  for (const target of options.targets) {
    const model = registry.find((entry) => entry.id === target.modelId &&
      (target.providerRowId === null || entry.provider === target.providerRowId));
    if (!model) {
      attempts.push({label: target.label, error: "model not registered"});
      continue;
    }
    try {
      return await options.invoke(model);
    } catch (error) {
      const text = errorText(error);
      attempts.push({label: target.label, error: text});
      if (target.providerRowId !== null) {
        try {
          await recordAiProviderError(options.db, options.ownerUserId, target.providerRowId, text);
        } catch (writeError) {
          console.error(`pi provider ${target.providerRowId} last_error write failed`, writeError);
        }
      }
      if (!isRetryable(error)) throw error;
    }
  }
  const reason = attempts.map((attempt) => `${attempt.label}: ${attempt.error}`).join("; ");
  console.error(`pi all providers failed: ${reason}`);
  throw new AppError(PI_ERRORS.allProvidersFailed, 502, {reason});
}

/**
 * `agent_prompt` 规则的 AI 调用入口（T06 接线）。只读聚合：一次 complete，
 * 不挂工具、不写业务表；跑在 cron 里，所以每次现建 registry（provider 配置随时可变）。
 */
export function createAgentPromptRunner(db: PiDb, env: Env): PiAgentPromptRunner {
  return async (rule, ownerUserId) => {
    const models = await buildModels(db, env, ownerUserId);
    const targets = await modelTargets(db, env, ownerUserId);
    return callWithFallback({
      db,
      ownerUserId,
      models,
      targets,
      invoke: async (model) => {
        const reply = await models.complete(model as Model<never>, {
          messages: [{
            role: "user",
            content: rule.message.trim() === "" ? rule.name : rule.message,
            timestamp: Date.now(),
          }],
        });
        return reply.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("");
      },
    });
  };
}
