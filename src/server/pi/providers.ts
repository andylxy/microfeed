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
 * 密钥加密存 D1（ADR-0082）：buildModels 注入 D1 CredentialStore，SDK 按 provider
 * 行 id 取密文解密，靠 credential.key 优先于 env。本文件与 store 都不落明文。
 */

import {
  createModels,
  createProvider,
  envApiKeyAuth,
  type AssistantMessage,
  type Message,
  type Model,
  type MutableModels,
  type Tool,
  type ToolCall,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import type {ToolExecutionApi, ToolRegistration} from "@earendil-works/pi-durable";
import type {Context as ToolContext} from "@earendil-works/chord/context";
import {anthropicMessagesApi} from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import {openAICompletionsApi} from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {CLOUDFLARE_PROVIDER_ID} from "agents/models/pi-ai";

import {AppError} from "@/shared/errors";
import {createPiAI} from "./ai-transport";
import {
  PI_MAX_TURNS,
  PI_PROVIDER_FATAL_STATUS,
  PI_PROVIDER_RETRYABLE_STATUS,
  isSafePiProviderUrl,
} from "@/shared/Pi";
import type {PiAiApiType, PiAiProvider, PiModelOption} from "@/shared/Pi";
import {piDebug} from "../debug";
import {createDbCredentialStore} from "./db-credential-store";
import {PI_ERRORS} from "./errors";
import {decryptProviderKey, type ProviderKeyEnv} from "./key-crypto";
import {
  getAiProvider,
  listAiProviders,
  readProviderKeyCipher,
  recordAiProviderError,
} from "./store";
import type {PiDb} from "./types";
import type {PiAgentPromptRunner, PiExecutorRunner} from "./scheduling";
import {executorToolset} from "./tools";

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
  models: PiModelLookup;
  targets: readonly PiModelTarget[];
  invoke: (model: PiModelRef) => Promise<T>;
}

export interface PiFallbackAttempt {
  label: string;
  error: string;
}

/** 一行 provider 的可用性缺陷；null = 可用。写入路径与装配路径共用同一判据。 */
export type PiProviderDefect =
  | "base_url_not_https"
  | "key_cipher_missing"
  | "key_cipher_unreadable";

/**
 * 判一行为什么不可用（ADR-0082 D4）。两条检查同时用于写入校验与装配复查：
 * 写入拦新错，装配容旧错（行可能是迁移或人工 SQL 写进来的）。
 *
 * key 来源有两种，用 `cipherOverride` 统一：
 * - 装配/下拉：不传，按行 id 点查 `api_key_cipher`；
 * - 写入：传请求体明文加密后的密文（新建/换 key），或库里现存密文（未换 key 的更新）。
 */
export async function providerDefect(
  db: PiDb,
  env: ProviderKeyEnv,
  row: {id: string; baseUrl: string; cipherOverride?: string | null},
): Promise<PiProviderDefect | null> {
  if (!isSafePiProviderUrl(row.baseUrl)) return "base_url_not_https";
  const cipher = row.cipherOverride !== undefined
    ? row.cipherOverride
    : await readProviderKeyCipher(db, row.id);
  if (cipher === null || cipher === "") return "key_cipher_missing";
  try {
    await decryptProviderKey(env, cipher);
  } catch {
    return "key_cipher_unreadable";
  }
  return null;
}

function providerApi(apiType: PiAiApiType) {
  return apiType === "anthropic-messages" ? anthropicMessagesApi() : openAICompletionsApi();
}

/**
 * 同一家 provider 可能被多个账号各配过一份（历史遗留的按账号配置）。读路径统一
 * 去重，避免 registry / 下拉出现重复项：同 (base_url, model_id) 只留 priority、id
 * 最小的那条（`listAiProviders` 已按此排序）。
 */
function dedupeProviders(rows: readonly PiAiProvider[]): PiAiProvider[] {
  const seen = new Set<string>();
  const unique: PiAiProvider[] = [];
  for (const row of rows) {
    const key = `${row.baseUrl}\u0000${row.modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

/**
 * 统一 registry：Workers AI 第 1 顺位 + 启用的第三方（priority 升序）。
 *
 * provider 是全站共享配置（`owner_user_id` 仅作创建者审计）：任何账号都装配同一份，
 * 不按 owner 过滤。
 *
 * 单行配置坏（迁移后未重录 key 的旧行、base_url 非 https 等）只跳过该行、不抛错，
 * 与 `listModelChoices` 的过滤口径一致。fail-closed 的边界是「不把空/坏 key 发给
 * 上游」——坏行不进 registry，自然不会被路由去请求；若整 registry 抛 500，会把
 * Workers AI 默认与其余正常行一并打挂，超出单行问题的影响面。管理员看到的方式：
 * 该行从下拉消失（listModelChoices 过滤）+ 下面的 `buildModels` 诊断日志记 `skipped`。
 * 写入与启用路径已先拦一遍，走到这里的坏行只剩「迁移期旧行」「配好后 KEK 轮换」。
 */
export async function buildModels(
  db: PiDb,
  env: Env,
): Promise<MutableModels> {
  const models = createModels({credentials: createDbCredentialStore(db, env)});
  const aiHandle = createPiAI(env);
  models.setProvider(aiHandle.ai.provider);
  const rows = dedupeProviders(await listAiProviders(db, {enabledOnly: true}));
  const skipped: Array<{id: string; defect: string}> = [];
  const assembled: Array<{id: string; modelId: string; name: string}> = [];
  for (const row of rows) {
    const defect = await providerDefect(db, env, row);
    if (defect !== null) {
      skipped.push({id: row.id, defect});
      continue;
    }
    assembled.push({id: row.id, modelId: row.modelId, name: row.name});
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
  // 诊断：装配结果。PI_DEBUG=1 才打印。
  // registryCount 是 createPiAI 返回的 AI 实例自带的 Cloudflare 目录规模（Workers AI +
  // AI Gateway），绝大多数只是注册进 registry、不会被路由到；真正可路由的只有
  // modelTargets：Workers AI 默认 1 个 + 库里启用的第三方。两者分开打印，避免把
  // 目录规模误读成「配了 60 个模型」。
  piDebug(env, "buildModels", {
    registryCount: models.getModels().length,
    routable: [
      ...(env.PI_MODEL_ID
        ? [{modelId: env.PI_MODEL_ID, providerRowId: null, label: "workers-ai"}]
        : []),
      ...assembled.map((row) => ({
        modelId: row.modelId,
        providerRowId: row.id,
        label: row.name || row.id,
      })),
    ],
    skipped,
    transport: aiHandle.transport,
  });
  return models;
}

/** 切换顺序：Workers AI 第 1，其余按 priority、id 升序（store 已排序，这里只追加）。全局配置，不按 owner 过滤。 */
export async function modelTargets(
  db: PiDb,
  env: {PI_MODEL_ID?: string},
): Promise<PiModelTarget[]> {
  const targets: PiModelTarget[] = [];
  const primary = env.PI_MODEL_ID;
  if (primary) targets.push({modelId: primary, providerRowId: null, label: "workers-ai"});
  const rows = dedupeProviders(await listAiProviders(db, {enabledOnly: true}));
  for (const row of rows) {
    targets.push({modelId: row.modelId, providerRowId: row.id, label: row.name || row.id});
  }
  return targets;
}

/**
 * 从 modelTargets 里挑第一个「可用」的第三方，跳过坏行（与 buildModels 同口径）。
 *
 * `modelTargets` 只查 enabled 不查 cipher，会把 key 缺失/不可解、base_url 非 https
 * 的坏行列进来；选中坏行必然 no_model 失败（它不进 buildModels 的 registry）。
 * 这里逐个用 `providerDefect` 校验、跳过坏行；全坏返回 null（调用方回落 Workers AI）。
 *
 * 依赖注入（`fetchRow` / `defectOf`）让本函数可纯测——测试传假实现，不碰 D1/DO。
 */
export async function pickPreferredThirdParty(
  targets: readonly PiModelTarget[],
  fetchRow: (providerRowId: string) => Promise<{id: string; baseUrl: string} | null>,
  defectOf: (row: {id: string; baseUrl: string}) => Promise<PiProviderDefect | null>,
): Promise<PiModelTarget | null> {
  for (const target of targets) {
    if (target.providerRowId === null) continue;
    const row = await fetchRow(target.providerRowId);
    if (!row) continue;
    if (await defectOf(row) !== null) continue;
    return target;
  }
  return null;
}

/**
 * 对话页模型下拉的可选项：Workers AI 默认模型 + 启用的第三方（全站共享）。
 *
 * 缺 Secret / 非 https 的 provider 行不列出——选了也会在装配期抛
 * `providerConfigInvalid`，不给用户摆一个必然失败的选项。
 */
export async function listModelChoices(
  db: PiDb,
  env: Env,
): Promise<PiModelOption[]> {
  const choices: PiModelOption[] = [];
  const primary = env.PI_MODEL_ID;
  if (primary) {
    choices.push({
      provider: CLOUDFLARE_PROVIDER_ID,
      id: primary,
      label: "Workers AI",
      isDefault: true,
    });
  }
  const rows = dedupeProviders(await listAiProviders(db, {enabledOnly: true}));
  for (const row of rows) {
    if (await providerDefect(db, env, row) !== null) continue;
    choices.push({
      provider: row.id,
      id: row.modelId,
      label: row.name || row.id,
      isDefault: false,
    });
  }
  return choices;
}

/**
 * 校验手动选择的 (provider, id) 是否属于全站可用的模型。
 *
 * Workers AI 只接受部署默认模型（buildModels 只注册了这一个）；第三方必须
 * 命中一条启用且模型 id 一致的 provider 行。
 */
export async function resolveModelChoice(
  db: PiDb,
  env: {PI_MODEL_ID?: string},
  provider: string,
  id: string,
): Promise<{provider: string; id: string}> {
  if (provider === CLOUDFLARE_PROVIDER_ID) {
    if (env.PI_MODEL_ID && id === env.PI_MODEL_ID) return {provider, id};
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const row = await getAiProvider(db, provider);
  if (!row || !row.enabled || row.modelId !== id) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  return {provider, id};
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
          await recordAiProviderError(options.db, target.providerRowId, text);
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
  return async (rule, _ownerUserId) => {
    const models = await buildModels(db, env);
    const targets = await modelTargets(db, env);
    return callWithFallback({
      db,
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

/** 执行器工具 execute 只用 args、不碰 api/context（ADR-0089），故这两参传桩即可。 */
const EXECUTOR_STUB_API = {} as ToolExecutionApi;
const EXECUTOR_STUB_CONTEXT = {} as ToolContext;

/**
 * 把一次工具执行的返回包装成回传给模型的 ToolResultMessage（ADR-0089）。
 *
 * 本仓工具的 execute 返回 `{output, details}`：`output` 已是 `[{type:"text",...}]`
 * 形态、直接给模型；异常时 `isError=true`，让模型看到失败并自行调整。
 */
function toToolResultMessage(
  call: ToolCall,
  result: {output?: ToolResultMessage["content"]; isError?: boolean},
): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: call.id,
    toolName: call.name,
    content: result.output ?? textContent("（工具无输出）"),
    isError: result.isError ?? false,
    timestamp: Date.now(),
  };
}

function textContent(value: string): ToolResultMessage["content"] {
  return [{type: "text", text: value}];
}

/**
 * executor 规则的 AI 调用入口（ADR-0089，T04）。
 *
 * 与裸 LLM `createAgentPromptRunner` 并列，**不改裸 LLM 现状**。区别：执行器挂任务域
 * 工具白名单（`executorToolset`），跑真工具循环——每轮 `models.complete` 把工具定义一并
 * 传入，收到 `toolCall` 块就在白名单里查到对应工具直接 `execute`（本仓工具 execute 只用
 * args），把结果包成 `ToolResultMessage` 追加进 messages，循环到模型不再要工具或达
 * `PI_MAX_TURNS`。执行器跑在 cron worker（无 DO storage），用不了 pi-durable `Harness.open`，
 * 故工具循环在此手搭，只复用工具定义本身。
 *
 * 执行器**不自行标 done**：完成由 fireRule 按判据判定（ADR-0090 D4），或由模型调
 * `proposeTaskComplete` 生成待确认提议、人在待确认页点头才真正标 done（HITL）。
 *
 * `taskId` 是本轮已解析出的目标任务 id（claim 模式取规则绑定任务、template 模式取本期
 * 建/复用的任务），由调用方（fireRule）保证非空；这里拼进用户消息，让执行 agent 明确
 * 「这次针对哪条任务干活」。
 */
export function createExecutorRunner(db: PiDb, env: Env): PiExecutorRunner {
  return async (rule, ownerUserId, taskId) => {
    const models = await buildModels(db, env);
    const targets = await modelTargets(db, env);
    return callWithFallback({
      db,
      models,
      targets,
      invoke: async (model) => {
        const context = {db, ownerUserId};
        // 工具定义复用既有 ToolRegistration（禁造轮子），装配一次、两处共用：
        // `tools` 收敛成 pi-ai 的 Tool 形状传给模型（只需 name/description/parameters），
        // `toolMap` 保留完整注册（含 execute）供循环里按名调用。
        const registrations = executorToolset(context);
        const tools: Tool[] = registrations.map(({name, description, parameters}) => ({
          name,
          description,
          parameters,
        }));
        const toolMap = new Map<string, ToolRegistration<any>>(
          registrations.map((tool) => [tool.name, tool]),
        );
        const criteria = rule.completionCriteria?.type ?? "manual";
        const messages: Message[] = [{
          role: "user",
          content: [
            `规则：${rule.name}`,
            rule.message.trim() === "" ? "" : `本次要做的：${rule.message}`,
            `目标任务 id：${taskId}（先用 taskList 找到它、读清当前状态，再决定怎么干）。`,
            completionCriteriaHint(criteria),
          ].filter(Boolean).join("\n"),
          timestamp: Date.now(),
        }];
        const summary: string[] = [];
        for (let turn = 0; turn < PI_MAX_TURNS; turn += 1) {
          const reply: AssistantMessage = await models.complete(model as Model<never>, {
            systemPrompt: EXECUTOR_SYSTEM_PROMPT,
            messages,
            tools,
          });
          messages.push(reply);
          for (const block of reply.content) {
            if (block.type === "text" && block.text.trim() !== "") summary.push(block.text);
          }
          const calls = reply.content.filter((block): block is ToolCall => block.type === "toolCall");
          if (reply.stopReason !== "toolUse" || calls.length === 0) break;
          for (const call of calls) {
            const tool = toolMap.get(call.name);
            if (!tool) {
              messages.push({
                role: "toolResult",
                toolCallId: call.id,
                toolName: call.name,
                content: textContent(`未知工具：${call.name}（不在执行器白名单内）`),
                isError: true,
                timestamp: Date.now(),
              });
              continue;
            }
            const result = await tool.execute(call.arguments, EXECUTOR_STUB_API, EXECUTOR_STUB_CONTEXT);
            messages.push(toToolResultMessage(call, result));
          }
        }
        return summary.join("\n");
      },
    });
  };
}

/** 执行器 system prompt：交代角色、最小权限边界与「不自行标 done」的硬约束（ADR-0089 / ADR-0090）。 */
const EXECUTOR_SYSTEM_PROMPT = [
  "你是 microfeed 后台里的任务执行器，按周期到点处理一条目标任务并真把它往前推。",
  "你只有任务域工具：taskList（读任务）、writeTask（新建任务）、writeTaskUpdate（改已有任务的",
  "标题/说明/截止/优先级）、proposeTaskComplete（提议完成）、timeNow（取时间）。",
  "没有写事实 / 写笔记 / 改规则的工具，也**没有直接标 done 的工具**——这是刻意的。",
  "硬约束：不要自己宣布任务已完成，也不要试图绕过 proposeTaskComplete。完成与否由系统按判据判定；",
  "需要人确认时用 proposeTaskComplete 生成待确认提议。干活前先用 taskList 读清任务当前状态。",
  "这一轮必须真的动用工具改动任务（writeTaskUpdate）或发起完成提议：只描述「打算怎么做」就收尾，",
  "等于这一轮什么也没推进。",
].join("\n");

/** 按判据给 agent 不同的收尾指引（ADR-0090 D1/D4）：判据由系统判定，agent 只负责把活干到位。 */
function completionCriteriaHint(type: string): string {
  if (type === "duePassed") {
    return "完成判据：duePassed（任务截止时间已过即视为完成，由系统判定，你不用自己标完成）。";
  }
  if (type === "checklistComplete") {
    return "完成判据：checklistComplete（任务说明里的 Markdown 复选框全部勾选即完成）。"
      + "干完活请用 writeTaskUpdate 把对应项从 [ ] 改成 [x]，系统会自动判定；"
      + "若某项确实无法完成（缺资料、需要人决定），用 proposeTaskComplete 提议完成并说明原因，由人核对；"
      + "不要自己宣布完成。";
  }
  return "完成判据：manual（无自动判据）。干完活后用 proposeTaskComplete 提议完成，"
    + "由人在后台确认；不要试图自己把任务标 done。";
}
