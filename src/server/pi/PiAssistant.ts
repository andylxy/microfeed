/**
 * 独立「Pi 助手」模块（ADR-0077）的 Durable Object 运行层。
 *
 * 一个会话 = 一个 DO 实例（do_name = pi:<sessionId>），transcript/inbox/tasks
 * 由 Pi Durable 写在自己的 SQLite，与 D1 的 pi_* 业务表物理隔离。
 *
 * DO 装配按真实 agents@0.33.0 / pi-durable@1.5.2 API（方案 §19）：
 * - Lifecycle.install(this) 包装 fetch/alarm/ws hooks，host = this；
 * - PiHarness 作为 LifecycleCapability 注册（lifecycle.use）；
 * - harness 工厂里 buildModels(Workers AI 第 1 顺位 + 全站启用的第三方) + 0 工具 registry；
 * - RPC 绕过 fetch，须显式 await lifecycle.start()（ensureStarted）。
 *
 * T06 起名录外第三方 provider 由 providers.ts 的 buildModels 汇总，失败切换
 * 走 callWithFallback（agent_prompt 规则用）。
 */

import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import {DurableObject} from "cloudflare:workers";
import {Lifecycle, type LifecycleObject} from "agents/lifecycle";
import {
  PiHarness,
  type PiModel,
  type PiReceipt,
  type PiSession,
} from "agents/harness/pi";
import {createPiAI} from "./ai-transport";
import {
  createRegistry,
  Harness,
  type AgentChange,
  type Registry,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {AppError} from "@/shared/errors";
import {piDebug, piDebugEnabled} from "../debug";
import {PI_ERRORS} from "./errors";
import {buildModels, modelTargets, pickPreferredThirdParty, providerDefect} from "./providers";
import {
  applyAgentToConversation,
  buildAgentChange,
  buildBuiltinAgentChange,
  readAgentIdentity,
  resolveToolRegistrations,
  writeAgentIdentity,
} from "./agent-switch";
import {buildStreamEvent, extractPartialParts, type PiLiveForStream} from "./piStream";
import {getAiProvider, nowIso} from "./store";
import {installPiTools} from "./tools";
import {getDisabledToolNames} from "./tool-registry-store";
import type {PiDb} from "./types";
import type {
  PiAgentPreset,
  PiAgentState,
  PiEntry,
  PiPendingOperation,
  PiStreamEvent,
} from "@/shared/Pi";

/** DO storage 内 transcript_epoch 的键名（与 D1 的 pi_session.transcript_epoch 比对）。 */
const EPOCH_KEY = "transcript_epoch";

export class PiAssistant extends DurableObject<Env> implements LifecycleObject<Env> {
  readonly lifecycle: Lifecycle<Env>;
  private readonly harness: PiHarness;
  private readonly model: PiModel;
  /** 首次 RPC 时由调用方（ajax，取 locals.authUser.id）固化；工具层靠它做账号隔离。 */
  private ownerUserId = "";
  /** 已把会话模型切到启用的第三方（避免每次提交重复 setModel）。 */
  private prefModelApplied = false;
  /** 本 DO 实例最后一次真正应用到 session 的模型；提交日志据此打印实际生效模型。 */
  private appliedModel: PiModel = {provider: "", id: ""};
  /** 当前活跃 SSE 流的收尾闭包（streamState 登记、streamAbort 调用）；null = 无活跃流。 */
  private activeStreamStop: (() => Promise<void>) | null = null;
  /** harness 工厂建的 registry，供切 agent 时把工具名映射成 ToolRegistration（ADR-0096 D2）。 */
  private toolRegistry: Registry | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    // Workers AI 是默认模型（PI_MODEL_ID）。名录外第三方在每次 harness 打开时
    // 由 buildModels 现查库装配——provider 配置随时可变，构造期只固定默认模型。
    const {ai, transport} = createPiAI(env);

    const id = env.PI_MODEL_ID;
    if (!id) throw new AppError(PI_ERRORS.aiNotConfigured, 500);
    const model = ai(id);
    this.model = {provider: model.provider, id: model.id};
    // 诊断：构造期配置快照。此处是「兜底默认模型」，不是会话实际使用模型；
    // 实际模型见 submitPrompt 的 model 字段（由 ensurePreferredModel 解析后写入）。
    piDebug(env, "PiAssistant.construct", {
      defaultModelId: id,
      aiBinding: Boolean(env.AI),
      transport,
      debugEnabled: piDebugEnabled(env),
    });
    this.appliedModel = this.model;

    this.harness = new PiHarness({
      defaults: {model: this.model, maxTurns: 12},
      harness: async ({storage, context, onWake}) => {
        const registry = createRegistry();
        this.toolRegistry = registry;
        const db = this.env.FEED_DB as unknown as PiDb;
        // 22 个工具在这里装配：ownerUserId 来自 claimOwner() 固化的闭包，不来自模型参数。
        // ADR-0100：installPiTools 改 async（读库底座人设），这里 await。
        // ADR-0102：传 env 供密钥门控解密（KEK=UPLOAD_SIGNING_KEY，DO 构造已持有）。
        await installPiTools(registry, db, this.ownerUserId, this.env);
        // D7：Workers AI 第 1 顺位 + 启用的第三方（全站共享配置，不按账号过滤）。
        const models = await buildModels(db, this.env);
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

  /**
   * 环境层修复（T07）：本地 miniflare 的 `env.AI`（Workers AI）没有真实后端，
   * 调用返回 `internal error`，AI 无法回复。只要配置了启用的第三方 provider
   * （如 sensenova，全站共享），新建或未显式选模型的会话首次提交就切到优先级
   * 最高的**可用**第三方。后续沿用；未配第三方（或第三方全坏）时不切、回落
   * Workers AI 默认。
   *
   * 「可用」与 buildModels 同口径（providerDefect）：cipher 缺失/不可解、base_url
   * 非 https 的坏行被跳过——它们不进 registry，选中必然 no_model 失败。
   *
   * 会话已有显式模型（D1 的 `pi_session.model_id` 不是默认 Workers AI）时不切：
   * `prefModelApplied` 只是 DO 内存字段，DO 被驱逐后重建会丢掉它，必须靠 D1 的
   * model_id 把用户此前的选择重新落到 DO。
   */
  private async ensurePreferredModel(
    session: PiSession,
    sessionModelId?: string | null,
  ): Promise<void> {
    if (this.prefModelApplied) return;
    const db = this.env.FEED_DB as unknown as PiDb;
    if (sessionModelId && sessionModelId !== this.model.id) {
      const chosen = (await modelTargets(db, this.env))
        .find((target) => target.modelId === sessionModelId);
      if (chosen) {
        const model = {
          provider: chosen.providerRowId ?? this.model.provider,
          id: chosen.modelId,
        };
        await session.setModel(model);
        this.appliedModel = model;
        piDebug(this.env, "restoreSessionModel", model);
      }
      this.prefModelApplied = true;
      return;
    }
    const targets = await modelTargets(db, this.env);
    // 只在「装配进 registry 的可用第三方」里选（与 buildModels 同口径 providerDefect），
    // 跳过 key 缺失等坏行；全坏返回 null → 不设偏好，回落 Workers AI 默认。
    const thirdParty = await pickPreferredThirdParty(
      targets,
      (rowId) => getAiProvider(db, rowId),
      (row) => providerDefect(db, this.env, row),
    );
    if (thirdParty?.providerRowId) {
      const model = {provider: thirdParty.providerRowId, id: thirdParty.modelId};
      await session.setModel(model);
      this.appliedModel = model;
      // 诊断：切到第三方模型。PI_DEBUG=1 才打印。
      piDebug(this.env, "preferThirdPartyModel", {
        provider: model.provider,
        modelId: model.id,
        label: thirdParty.label,
      });
    }
    this.prefModelApplied = true;
  }

  /**
   * 把会话切回「自动」：恢复 Workers AI 默认模型，并清掉偏好标记，
   * 下次提交重新按 modelTargets 选第三方。
   */
  async setAutoModel(ownerUserId: string, sessionId: string): Promise<void> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    await this.harness.session().setModel({provider: this.model.provider, id: this.model.id});
    this.appliedModel = this.model;
    const db = this.env.FEED_DB as unknown as PiDb;
    await db.prepare(
      "UPDATE pi_session SET model_id = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
    ).bind(this.model.id, nowIso(), ownerUserId, sessionId).run();
    this.prefModelApplied = false;
  }

  /** 提交指令（首参是 UserInput；纯文本可直接传 string）。 */
  async submitPrompt(
    ownerUserId: string,
    text: string,
    operationId: string,
    sessionModelId?: string | null,
  ): Promise<PiReceipt> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    const session = this.harness.session();
    // 环境层修复：本地 Workers AI 不可用，优先切到启用的第三方（如 sensenova）。
    await this.ensurePreferredModel(session, sessionModelId);
    // 诊断：提交入口（截断前 200 字符，避免刷屏）。PI_DEBUG=1 才打印。
    // model = 本次真实生效模型（ensurePreferredModel 解析后写入 appliedModel），
    // 不再打印构造期兜底默认值，避免误以为请求走了默认 glm。
    piDebug(this.env, "submitPrompt", {
      text: text.slice(0, 200),
      operationId,
      model: this.appliedModel,
      defaultModel: this.model.id,
    });
    return session.submit(text, {operationId});
  }

  /** 等待某次 run 结束（供 prompt 类端点用）。 */
  async ask(
    ownerUserId: string,
    text: string,
    operationId: string,
    sessionModelId?: string | null,
  ) {
    this.claimOwner(ownerUserId);
    const receipt = await this.submitPrompt(ownerUserId, text, operationId, sessionModelId);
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
    this.appliedModel = model;
    const db = this.env.FEED_DB as unknown as PiDb;
    await db.prepare(
      "UPDATE pi_session SET model_id = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
    ).bind(model.id, nowIso(), ownerUserId, sessionId).run();
    // 手动选定的模型优先：置位后 ensurePreferredModel 不再把它覆盖回第三方。
    this.prefModelApplied = true;
  }

  /**
   * 切 agent（ADR-0096）：预设由 ajax 层读好传入，本层只做 SDK 原子替换 + 记录。
   * 工具名映射回 ToolRegistration 对象后才能进 configure()——传字符串会得到 [undefined]，
   * 工具全失。身份写 pi_session 的身份列（ADR-0098），不写 transcript entry（避开
   * state.ts 的 409 守卫）。
   */
  async setAgent(
    ownerUserId: string,
    sessionId: string,
    preset: PiAgentPreset,
  ): Promise<void> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    const registered = this.registeredTools();
    const db = this.env.FEED_DB as unknown as PiDb;
    // 全局启停（用户 2026-11-26 分叉①）：读禁用名单传入 resolve，禁用的工具从预设
    // toolNames 里静默剔除（其余照常），而不是 fast-fail 报错。
    const disabled = await getDisabledToolNames(db);
    const tools = resolveToolRegistrations(registered, preset.toolNames, disabled);
    const previous = await readAgentIdentity(db, ownerUserId, sessionId);
    await this.configureConversation(buildAgentChange(preset, tools));
    await writeAgentIdentity(db, ownerUserId, sessionId, {
      presetId: preset.id,
      presetName: preset.name,
      fromPresetId: previous?.presetId ?? "",
      fromPresetName: previous?.presetName ?? "",
      switchedAt: nowIso(),
    });
  }

  /**
   * 回内置默认（ADR-0098 D5）：`instructions` 置空、工具还原全量，身份列写成「无预设」。
   * `from*` 记切换前的预设，便于追溯这次回退是从谁切走的。
   */
  async clearAgent(ownerUserId: string, sessionId: string): Promise<void> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    const db = this.env.FEED_DB as unknown as PiDb;
    const previous = await readAgentIdentity(db, ownerUserId, sessionId);
    await this.configureConversation(buildBuiltinAgentChange(this.registeredTools()));
    await writeAgentIdentity(db, ownerUserId, sessionId, {
      presetId: "",
      presetName: "",
      fromPresetId: previous?.presetId ?? "",
      fromPresetName: previous?.presetName ?? "",
      switchedAt: nowIso(),
    });
  }

  /** registry 里的工具对象；未装配（构造未完成）时抛，不返回空数组冒充「没有工具」。 */
  private registeredTools(): ToolRegistration[] {
    if (!this.toolRegistry) throw new AppError(PI_ERRORS.invalidInput, 400);
    return this.toolRegistry.snapshot().tools().map((entry) => entry.tool);
  }

  private async configureConversation(change: AgentChange): Promise<void> {
    const pi = await this.harness.pi();
    const conversation = await pi.root(BACKGROUND_CONTEXT);
    if (!conversation) throw new AppError(PI_ERRORS.notFound, 404);
    await applyAgentToConversation(conversation, change);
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

  /**
   * 读一次状态：watch() 单读 + pending()；不轮询（轮询在客户端 2s）。
   *
   * `sessionModelId` 由调用方从 D1 pi_session.model_id 传入（下拉选中值），
   * 与 DO 内存 `appliedModel`（真正 setModel 的值）一起打进诊断日志：
   * 两者不一致即说明自动模式把用户选择覆盖了，便于定位 model_error。
   */
  async readState(ownerUserId: string, sessionModelId?: string | null): Promise<PiAgentState> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    const session = this.harness.session();
    const watch = await session.watch();
    const pending = await this.harness.pending();
    const busy = await session.busy();
    const live = watch.value.docs["pi.live"] as
      | {runFailure?: {reason?: string; message?: string}}
      | undefined;
    // 诊断：每次轮询的状态（前端 2s 一次），runFailure 非空即「AI 回复失败」的现场。PI_DEBUG=1 才打印。
    // selectedModelId = 用户在下拉里选中的（D1 权威）；appliedModel = 本次真正应用到 session 的；
    // prefModelApplied = true 表示手动选择受保护、自动模式不会覆盖。三者对照定位模型报错。
    piDebug(this.env, "readState", {
      busy,
      runFailure: live?.runFailure ?? null,
      pendingCount: pending.length,
      selectedModelId: sessionModelId ?? null,
      appliedModel: this.appliedModel,
      defaultModelId: this.model.id,
      prefModelApplied: this.prefModelApplied,
    });
    const liveForStream = watch.value.docs["pi.live"] as PiLiveForStream | undefined;
    return {
      busy,
      live: live
        ? {runFailure: live.runFailure
            ? {reason: live.runFailure.reason, message: live.runFailure.message}
            : null}
        : null,
      // 轮询兜底：busy 时把 pi.live 的 partial（思考/正文）一并带出，前端据此展开思考。
      partial: busy
        ? extractPartialParts(liveForStream?.generation?.message?.content)
        : null,
      pending: pending.map((op) => ({
        id: String(op.operationId),
        status: op.status === "running" ? "running" : "queued",
      })) as PiPendingOperation[],
      transcriptEpoch: await this.readEpoch(),
    };
  }

  /**
   * 流式读（ADR-0083）：订阅 session.watch() 的 pi.live.generation.message partial，
   * 每 ~100ms 一条全量快照经 controller.enqueue 推给 SSE。
   *
   * controller 由 Worker 的 ReadableStream 传入（DO RPC 支持按引用传 RpcTarget，
   * ReadableStreamDefaultController 是 RpcTarget），DO 在 watch listener 里 enqueue，
   * Worker 把同一 ReadableStream 作为 text/event-stream 响应体。
   *
   * 载荷 = 全量快照 {busy, thinking, text, runFailure, done}，非 delta：前端直接渲染、
   * 不做增量合并。done=true 表示本次 run 结束、partial 已转正为 transcript 的 assistant
   * entry（busy false 且 generation 已清），发一条终态后 stop() 收尾，前端据此拉全量
   * entries 并关流。
   */
  async streamState(
    ownerUserId: string,
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): Promise<void> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    const session = this.harness.session();
    const watch = await session.watch();
    const encoder = new TextEncoder();
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      if (this.activeStreamStop === stop) this.activeStreamStop = null;
      try {
        await watch.stop();
      } catch (error) {
        // watch 已随 run 结束自行关闭：重复 stop 属预期，记诊断不中断收尾。
        piDebug(this.env, "streamState.stop.watchAlreadyClosed", error);
      }
      try {
        controller.close();
      } catch (error) {
        // Worker 侧已 abort/关闭（切会话、组件卸载）：记诊断不中断收尾。
        piDebug(this.env, "streamState.stop.controllerAlreadyClosed", error);
      }
    };
    // 登记为活跃流：一个会话同一时刻只有一条 SSE（前端只开一个 EventSource），
    // 新流顶掉旧引用；streamAbort 据此让前端断开时立刻收尾。
    this.activeStreamStop = stop;
    const push = (event: PiStreamEvent) => {
      try {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      } catch (error) {
        // enqueue 失败 = 流已关，交给 watch.closed 收尾；记诊断便于定位异常断流。
        piDebug(this.env, "streamState.push.enqueueFailed", error);
      }
    };
    const snapshot = (done: boolean): PiStreamEvent =>
      buildStreamEvent(watch.value.docs["pi.live"] as PiLiveForStream | undefined, !done);
    // 竞态守卫：submit 的 receipt 是「durable 即返回、模型可能还没跑」，刚订阅时 busy
    // 可能仍 false。只有见过 busy=true（run 真正起来了）之后的 busy=false 才算结束，
    // 否则首轮就发 done 会提前关流、错过整段回复。
    let seenBusy = false;
    // watch listener：每 ~100ms partial commit 触发一次；run 结束（generation 清、
    // busy 转 false）发 done 终态。busy 与 partial 只在 pi.live，transcript 生成中无
    // assistant 行，故 partial 只能从这里订阅，不能等 entries。
    watch.start(async () => {
      if (stopped) return;
      const busy = await session.busy();
      if (busy) {
        seenBusy = true;
        push(snapshot(false));
        return;
      }
      if (!seenBusy) return; // run 尚未启动：等下一次 revision，不发 done。
      push(snapshot(true));
      void stop();
    });
    // 守底：watch 异常关闭（DO 驱逐 / abort）时也收尾，不让 SSE 悬挂。
    void watch.closed.then(() => {
      if (!stopped) void stop();
    });
  }

  /**
   * 前端断开 SSE（切会话 / 组件卸载）时由 stream.ts 的 cancel 调用：立刻收尾活跃流。
   * streamState 把自己的 stop 闭包登记在 activeStreamStop；一个会话同一时刻只有一条
   * SSE（前端只开一个 EventSource），abort 即调它关 watch + close controller。无活跃流
   * （已随 run 结束清场）时静默返回。
   */
  async streamAbort(ownerUserId: string): Promise<void> {
    this.claimOwner(ownerUserId);
    const stop = this.activeStreamStop;
    if (stop) await stop();
  }

  /** 最近 N 条 transcript（entries(query, limit, context?)；query={} 合法）。 */
  async readEntries(ownerUserId: string, limit = 20): Promise<PiEntry[]> {
    this.claimOwner(ownerUserId);
    await this.ensureStarted();
    const page = await this.harness.session().entries({}, limit);
    return page.items.map((entry) => {
      const message = this.entryMessage(entry);
      const parts = extractPartialParts(message?.content);
      return {
        id: String((entry as {id?: unknown}).id ?? ""),
        role: this.mapRole(message?.role),
        text: parts.text,
        thinking: parts.thinking,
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
