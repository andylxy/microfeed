/**
 * 独立「Pi 助手」模块（ADR-0077）的 Durable Object 运行层。
 *
 * 一个会话 = 一个 DO 实例（do_name = pi:<sessionId>），transcript/inbox/tasks
 * 由 Pi Durable 写在自己的 SQLite，与 D1 的 pi_* 业务表物理隔离。
 *
 * DO 装配按真实 agents@0.33.0 / pi-durable@1.5.2 API（方案 §19）：
 * - Lifecycle.install(this) 包装 fetch/alarm/ws hooks，host = this；
 * - PiHarness 作为 LifecycleCapability 注册（lifecycle.use）；
 * - harness 工厂里 createModels() + setProvider(ai.provider)，0 工具 registry；
 * - RPC 绕过 fetch，须显式 await lifecycle.start()（ensureStarted）。
 *
 * T06 再补名录外第三方 provider 与 callWithFallback 错误分类循环。
 */

import {DurableObject} from "cloudflare:workers";
import {Lifecycle, type LifecycleObject} from "agents/lifecycle";
import {PiHarness, type PiModel, type PiReceipt} from "agents/harness/pi";
import {createAI} from "agents/models/pi-ai";
import {createModels} from "@earendil-works/pi-ai";
import {createRegistry, Harness} from "@earendil-works/pi-durable";
import {AppError} from "@/shared/errors";
import {PI_ERRORS} from "./handlers";
import type {PiAgentState, PiEntry, PiPendingOperation} from "@/shared/Pi";

/** DO storage 内 transcript_epoch 的键名（与 D1 的 pi_session.transcript_epoch 比对）。 */
const EPOCH_KEY = "transcript_epoch";

export class PiAssistant extends DurableObject<Env> implements LifecycleObject<Env> {
  readonly lifecycle: Lifecycle<Env>;
  private readonly harness: PiHarness;
  private readonly model: PiModel;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    // Workers AI 第 1 顺位（名录外第三方在 T06 追加 setProvider）。
    const ai = createAI({binding: env.AI});
    const models = createModels();
    models.setProvider(ai.provider);

    const id = env.PI_MODEL_ID;
    if (!id) throw new AppError(PI_ERRORS.aiNotConfigured, 500);
    const model = ai(id);
    this.model = {provider: model.provider, id: model.id};

    this.harness = new PiHarness({
      defaults: {model: this.model, maxTurns: 12},
      harness: async ({storage, context, onWake}) => {
        const registry = createRegistry();
        return Harness.open(storage, {models, registry, onWake}, context);
      },
    });

    this.lifecycle = Lifecycle.install(this);
    this.lifecycle.use(this.harness);
  }

  async onStart(): Promise<void> {
    // PiHarness.onStart 由 SDK 处理，宿主无需额外动作。
  }

  /** RPC 绕过 fetch，须显式启动 lifecycle。 */
  private async ensureStarted(): Promise<void> {
    await this.lifecycle.start();
  }

  /** 提交指令（首参是 UserInput；纯文本可直接传 string）。 */
  async submitPrompt(text: string, operationId: string): Promise<PiReceipt> {
    await this.ensureStarted();
    return this.harness.session().submit(text, {operationId});
  }

  /** 等待某次 run 结束（供 prompt 类端点用）。 */
  async ask(text: string, operationId: string) {
    const receipt = await this.submitPrompt(text, operationId);
    return this.harness.wait(receipt.operationId);
  }

  /** 继续空闲会话（无新输入，重跑现有 transcript）。 */
  async continueRun(operationId?: string) {
    await this.ensureStarted();
    return this.harness.session().continue(
      operationId ? {operationId} : undefined,
    );
  }

  /** 切模型：PiModel 只需 provider/id，且必须在 models registry 中。 */
  async setModel(model: PiModel): Promise<void> {
    await this.ensureStarted();
    await this.harness.session().setModel(model);
  }

  /** 首次提交前把 D1 的 transcript_epoch 写进 DO storage（快照丢失第二判据，方案 §17-A6）。
   *  只写一次：已存在则保持，避免同会话重复提交改写基准值。 */
  async initTranscript(epoch: number): Promise<void> {
    const current = await this.ctx.storage.get<number>(EPOCH_KEY);
    if (current === undefined) await this.ctx.storage.put(EPOCH_KEY, epoch);
  }

  /** 读 DO 侧 epoch；null = 从未初始化（history 与 D1 无从比对）。 */
  async readEpoch(): Promise<number | null> {
    const value = await this.ctx.storage.get<number>(EPOCH_KEY);
    return value ?? null;
  }

  /** 读一次状态：watch() 单读 + pending()；不轮询（轮询在客户端 2s）。 */
  async readState(): Promise<PiAgentState> {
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
  async readEntries(limit = 20): Promise<PiEntry[]> {
    await this.ensureStarted();
    const page = await this.harness.session().entries({}, limit);
    return page.items.map((entry) => ({
      id: String((entry as {id?: unknown}).id ?? ""),
      role: this.mapRole((entry as {role?: unknown}).role),
      text: this.entryText(entry),
      createdAt: typeof (entry as unknown as {createdAt?: unknown}).createdAt === "string"
        ? (entry as unknown as {createdAt: string}).createdAt
        : null,
    }));
  }

  private mapRole(role: unknown): PiEntry["role"] {
    if (role === "user" || role === "assistant" || role === "tool" || role === "system") {
      return role;
    }
    return "system";
  }

  private entryText(entry: unknown): string {
    const content = (entry as {message?: {content?: unknown}}).message?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (part as {text?: unknown}).text)
        .filter((text): text is string => typeof text === "string")
        .join("");
    }
    return "";
  }

  /** 销毁存储：先 abort 会话，再用 Cloudflare DO 原生 deleteAll。 */
  async destroyStorage(): Promise<void> {
    await this.ensureStarted();
    await this.harness.session().abort();
    await this.ctx.storage.deleteAll();
  }
}
