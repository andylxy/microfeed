/**
 * 独立「Pi 助手」模块（ADR-0077）的 Durable Object 运行层。
 *
 * 一个会话 = 一个 DO 实例（do_name = pi:<sessionId>），transcript/inbox/tasks
 * 由 Pi Durable 写在自己的 SQLite，与 D1 的 pi_* 业务表物理隔离。
 *
 * DO 装配按真实 agents@0.33.0 / pi-durable@1.5.2 API（方案 §19）：
 * - Lifecycle.install(this) 包装 fetch/alarm/ws hooks，host = this；
 * - PiHarness 作为 LifecycleCapability 注册（lifecycle.use）；
 * - harness 工厂里 buildModels(Workers AI 第 1 顺位 + 该账号启用的第三方) + 0 工具 registry；
 * - RPC 绕过 fetch，须显式 await lifecycle.start()（ensureStarted）。
 *
 * T06 起名录外第三方 provider 由 providers.ts 的 buildModels 汇总，失败切换
 * 走 callWithFallback（agent_prompt 规则用）。
 */

import {DurableObject} from "cloudflare:workers";
import {Lifecycle, type LifecycleObject} from "agents/lifecycle";
import {PiHarness, type PiModel, type PiReceipt} from "agents/harness/pi";
import {createAI} from "agents/models/pi-ai";
import {createRegistry, Harness} from "@earendil-works/pi-durable";
import {AppError} from "@/shared/errors";
import {PI_ERRORS} from "./errors";
import {buildModels} from "./providers";
import {nowIso} from "./store";
import {installPiTools} from "./tools";
import type {PiDb} from "./types";
import type {PiAgentState, PiEntry, PiPendingOperation} from "@/shared/Pi";

/** DO storage 内 transcript_epoch 的键名（与 D1 的 pi_session.transcript_epoch 比对）。 */
const EPOCH_KEY = "transcript_epoch";

export class PiAssistant extends DurableObject<Env> implements LifecycleObject<Env> {
  readonly lifecycle: Lifecycle<Env>;
  private readonly harness: PiHarness;
  private readonly model: PiModel;
  /** 首次 RPC 时由调用方（ajax，取 locals.authUser.id）固化；工具层靠它做账号隔离。 */
  private ownerUserId = "";

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    // Workers AI 是默认模型（PI_MODEL_ID）。名录外第三方在每次 harness 打开时
    // 由 buildModels 现查库装配——provider 配置随时可变，构造期只固定默认模型。
    const ai = createAI({binding: env.AI});

    const id = env.PI_MODEL_ID;
    if (!id) throw new AppError(PI_ERRORS.aiNotConfigured, 500);
    const model = ai(id);
    this.model = {provider: model.provider, id: model.id};

    this.harness = new PiHarness({
      defaults: {model: this.model, maxTurns: 12},
      harness: async ({storage, context, onWake}) => {
        const registry = createRegistry();
        const db = this.env.FEED_DB as unknown as PiDb;
        // 19 个工具在这里装配：ownerUserId 来自 claimOwner() 固化的闭包，不来自模型参数。
        installPiTools(registry, db, this.ownerUserId);
        // D7：Workers AI 第 1 顺位 + 该账号启用的第三方，按 priority 顺序注册。
        const models = await buildModels(db, this.env, this.ownerUserId);
        return Harness.open(storage, {models, registry, onWake}, context);
      },
    });

    this.lifecycle = Lifecycle.install(this);
    this.lifecycle.use(this.harness);
  }

  /**
   * 固化本实例的账号 id。
   *
   * 空值直接拒（不静默用空串，否则工具层会以空账号查库）；同一实例上换成另一个账号
   * 也拒——一个会话只能属于一个 owner，否则工具闭包会跨账号读写。
   */
  private claimOwner(ownerUserId: string): void {
    const value = ownerUserId.trim();
    if (value === "") throw new AppError(PI_ERRORS.invalidInput, 400);
    if (this.ownerUserId === "") {
      this.ownerUserId = value;
      return;
    }
    if (this.ownerUserId !== value) throw new AppError(PI_ERRORS.invalidInput, 400);
  }

  async onStart(): Promise<void> {
    // PiHarness.onStart 由 SDK 处理，宿主无需额外动作。
  }

  /** RPC 绕过 fetch，须显式启动 lifecycle。 */
  private async ensureStarted(): Promise<void> {
    await this.lifecycle.start();
  }

  /** 提交指令（首参是 UserInput；纯文本可直接传 string）。 */
  async submitPrompt(ownerUserId: string, text: string, operationId: string): Promise<PiReceipt> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    return this.harness.session().submit(text, {operationId});
  }

  /** 等待某次 run 结束（供 prompt 类端点用）。 */
  async ask(ownerUserId: string, text: string, operationId: string) {
    this.claimOwner(ownerUserId);
    const receipt = await this.submitPrompt(ownerUserId, text, operationId);
    return this.harness.wait(receipt.operationId);
  }

  /** 继续空闲会话（无新输入，重跑现有 transcript）。 */
  async continueRun(ownerUserId: string, operationId?: string) {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    return this.harness.session().continue(
      operationId ? {operationId} : undefined,
    );
  }

  /**
   * 切模型：PiModel 只需 provider/id，且必须在 models registry 中。
   *
   * 成功后同步 `pi_session.model_id`（方案 §17-A1）：D1 的 model_id 是创建时
   * 快照，不同步的话侧栏徽标永远停在创建时的模型上，切换等于没发生。
   */
  async setModel(ownerUserId: string, sessionId: string, model: PiModel): Promise<void> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    await this.harness.session().setModel(model);
    const db = this.env.FEED_DB as unknown as PiDb;
    await db.prepare(
      "UPDATE pi_session SET model_id = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
    ).bind(model.id, nowIso(), ownerUserId, sessionId).run();
  }

  /** 首次提交前把 D1 的 transcript_epoch 写进 DO storage（快照丢失第二判据，方案 §17-A6）。
   *  只写一次：已存在则保持，避免同会话重复提交改写基准值。 */
  async initTranscript(ownerUserId: string, epoch: number): Promise<void> {
    this.claimOwner(ownerUserId);
    const current = await this.ctx.storage.get<number>(EPOCH_KEY);
    if (current === undefined) await this.ctx.storage.put(EPOCH_KEY, epoch);
  }

  /** 读 DO 侧 epoch；null = 从未初始化（history 与 D1 无从比对）。 */
  async readEpoch(): Promise<number | null> {
    const value = await this.ctx.storage.get<number>(EPOCH_KEY);
    return value ?? null;
  }

  /** 读一次状态：watch() 单读 + pending()；不轮询（轮询在客户端 2s）。 */
  async readState(ownerUserId: string): Promise<PiAgentState> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    const session = this.harness.session();
    const watch = await session.watch();
    const pending = await this.harness.pending();
    const live = watch.value.docs["pi.live"] as
      | {runFailure?: {reason?: string; message?: string}}
      | undefined;
    return {
      busy: await session.busy(),
      live: live
        ? {runFailure: live.runFailure
            ? {reason: live.runFailure.reason, message: live.runFailure.message}
            : null}
        : null,
      pending: pending.map((op) => ({
        id: String(op.operationId),
        status: op.status === "running" ? "running" : "queued",
      })) as PiPendingOperation[],
      transcriptEpoch: await this.readEpoch(),
    };
  }

  /** 最近 N 条 transcript（entries(query, limit, context?)；query={} 合法）。 */
  async readEntries(ownerUserId: string, limit = 20): Promise<PiEntry[]> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    const page = await this.harness.session().entries({}, limit);
    return page.items.map((entry) => {
      const message = this.entryMessage(entry);
      return {
        id: String((entry as {id?: unknown}).id ?? ""),
        role: this.mapRole(message?.role),
        text: this.messageText(message?.content),
        createdAt: this.messageCreatedAt(message?.timestamp),
      };
    });
  }

  /**
   * pi-durable 的 `EntryRecord` 用 `kind`（UserEntry/AssistantEntry/SystemEntry/…）
   * 作判别符，消息本体在 `model: Message[]`（各 kind 都是单元素数组）。角色、文本、
   * 时间都从首条 message 取，而不是 EntryRecord 顶层——顶层没有 role/text 字段。
   */
  private entryMessage(entry: unknown): {role?: unknown; content?: unknown; timestamp?: unknown} | null {
    const model = (entry as {model?: unknown}).model;
    if (!Array.isArray(model) || model.length === 0) return null;
    const first = model[0];
    if (typeof first !== "object" || first === null) return null;
    return first as {role?: unknown; content?: unknown; timestamp?: unknown};
  }

  private mapRole(role: unknown): PiEntry["role"] {
    if (role === "user" || role === "assistant" || role === "tool" || role === "system") {
      return role;
    }
    return "system";
  }

  /** message.content → 纯文本：字符串直接用；分块数组只拼 text 块（丢 thinking/tool-call）。 */
  private messageText(content: unknown): string {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (part as {text?: unknown}).text)
        .filter((text): text is string => typeof text === "string")
        .join("");
    }
    return "";
  }

  /** message.timestamp（epoch 毫秒）→ ISO 字符串；非有限数值返回 null（前端按无时间处理）。 */
  private messageCreatedAt(timestamp: unknown): string | null {
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
    return new Date(timestamp).toISOString();
  }

  /** 销毁存储：先 abort 会话，再用 Cloudflare DO 原生 deleteAll。 */
  async destroyStorage(ownerUserId: string): Promise<void> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    await this.harness.session().abort();
    await this.ctx.storage.deleteAll();
  }
}
