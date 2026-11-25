/**
 * Pi 助手 · 对话 tab（ADR-0077 T02）：会话列表 + 消息流 + prompt 提交 +
 * 2 秒 state 轮询（提交后留 45 秒宽限窗；空闲且新回复已落盘、或异常连续 3 次才停）。
 *
 * 布局按 talorys Chat 的顺序：左会话列表 → 右「固定头 → 消息滚动区 → 底部 composer」。
 * 配色/圆角沿用 microfeed token；assistant 正文走共享 AdminMarkdownPreview 渲染。
 *
 * transcript 端点按 pi-durable 默认返回 newest-first，这里翻成时间正序再渲染，
 * 让最新一条在底部（与 talorys 一致）。模型回复用纯前端打字机逐字呈现。
 */

import {useCallback, useEffect, useLayoutEffect, useRef, useState} from "react";

import {ArrowUp, Bot, Check, Copy, Cpu, MoreHorizontal, Pencil, Plus, Search, Sparkles, Trash2, User} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import AdminMarkdownPreview from "@/components/admin/shared/AdminMarkdownPreview";
import AdminSelect, {type AdminSelectOption} from "@/components/admin/shared/AdminSelect";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {
  PiAgentIdentity,
  PiAgentOption,
  PiAgentState,
  PiEntry,
  PiModelOption,
  PiSessionAdmin,
  PiStreamEvent,
  PiSubmitReceipt,
} from "@/shared/Pi";
import {formatPiRelative, piRelativeLabels, readErrorMessage} from "./piFormat";
import {shouldStopOnTranscriptMissing, shouldStopPolling} from "./piPolling";
import {
  advanceReveal,
  displayText,
  syncRevealProgress,
  TYPEWRITER_INTERVAL_MS,
  type RevealMap,
} from "./piTypewriter";

interface StateResponse {
  state: PiAgentState;
  entries: PiEntry[];
  /** 会话当前身份（ADR-0098）；null = 从未切换过，下拉显示「默认助手」。 */
  agent: PiAgentIdentity | null;
}

interface Props {
  sessions: PiSessionAdmin[];
  currentId: string;
  onSelect: (id: string) => void;
  onRefreshSessions: () => void;
}

const POLL_INTERVAL_MS = 2000;
/** 提交后 transcript 落盘可能晚于 D1 回执；宽限窗内不因「空闲 / 409」停轮询。 */
const POLL_GRACE_MS = 45_000;
/** 网络连续失败 3 次才停表，避免单次抖动让回复永远不再被拉取。 */
const MAX_POLL_FAILURES = 3;

/** 模型选项：value 仅作 AdminSelect 的唯一键；provider/modelId 随 option 携带，不从 value 反解。 */
type ModelSelectOption = AdminSelectOption & {provider: string; modelId: string};
const modelOptionValue = (choice: {provider: string; id: string}): string =>
  `${choice.provider}\u0000${choice.id}`;

/** 三点脉冲：空文本 assistant 占位与「正在思考」块共用。 */
function ThinkingDots({label}: {label?: string}) {
  return (
    <div
      role="status"
      aria-label={label}
      className={`flex h-7 items-center gap-1${label ? " text-xs text-muted-foreground" : ""}`}
    >
      <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground" />
      <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground [animation-delay:150ms]" />
      <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground [animation-delay:300ms]" />
      {label ? <span className="ml-1">{label}</span> : null}
    </div>
  );
}

/**
 * 思考过程块（ADR-0083）：生成中（streaming）展开、随部分快照实时刷新灰色小字；
 * 回复结束后该流式块整块卸载，由已落盘的历史块（默认折叠）接管，用户可手动开合。
 */
function ThinkingBlock({text, streaming, t}: {
  text: string;
  streaming?: boolean;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  // 流式块生成中展开；历史块（无 streaming）默认折叠，均保留手动开合。
  const [open, setOpen] = useState(streaming === true);
  if (!text.trim()) return null;
  return (
    <div className="mb-2 overflow-hidden rounded-lg border border-dashed border-border">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground"
      >
        <Cpu className="size-3.5" />
        {open ? (streaming ? t("pi.ui.thinkingStream") : t("pi.ui.thinkingHide")) : t("pi.ui.thinkingToggle")}
      </button>
      {open ? (
        <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words border-t border-dashed border-border px-2.5 py-2 text-xs leading-5 text-muted-foreground">
          {text}
        </p>
      ) : null}
    </div>
  );
}

export function PiChatTab({sessions, currentId, onSelect, onRefreshSessions}: Props) {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiEntry[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<PiAgentState | null>(null);
  const [sessionQuery, setSessionQuery] = useState("");
  /** 会话行 hover 菜单：空 id = 关闭；填 id 打开对应行的菜单。 */
  const [menuId, setMenuId] = useState("");
  const [renaming, setRenaming] = useState<{id: string; title: string} | null>(null);
  const [deleting, setDeleting] = useState<PiSessionAdmin | null>(null);
  /** 模型下拉：可选项（owner 级，加载一次）+ 用户显式选择（null = 跟随会话默认）。 */
  const [models, setModels] = useState<PiModelOption[]>([]);
  const [selectedModel, setSelectedModel] = useState<{provider: string; id: string} | null>(null);
  /** ADR-0096：agent 下拉。普通用户只能选用，配置入口在 pi/agents 页按权限码挡。 */
  const [agents, setAgents] = useState<PiAgentOption[]>([]);
  /** ADR-0098：全局默认预设（null = 没有预设被设为默认，由内置默认回答）。 */
  const [defaultPreset, setDefaultPreset] = useState<PiAgentOption | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  /** 已复制回复的消息 id，1.5 秒后复原，用于切换图标。 */
  const [copiedId, setCopiedId] = useState("");
  /** 每条 assistant 消息已揭示的字符数：新消息从 0 开始逐字，历史消息初次加载即全文。 */
  const [revealed, setRevealed] = useState<RevealMap>({});
  /** SSE 流式中的思考/正文快照（ADR-0083）：生成中实时显示；null = 非流式。 */
  const [stream, setStream] = useState<{thinking: string; text: string; failure: string} | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const stickToBottom = useRef(true);
  /** 当前打开的会话行菜单容器：pointerdown 守卫用它判断点击是否在菜单内。 */
  const menuRef = useRef<HTMLDivElement | null>(null);
  // 打字机用 ref 镜像最新值：ticker 是单一稳定 interval，只读 ref，
  // 不随 revealed/entries 的重渲染重建，避免轮询与逐字更新互相打断。
  const entriesRef = useRef<PiEntry[]>([]);
  const revealedRef = useRef<RevealMap>({});
  const pollUntilRef = useRef(0);
  const replyBaselineRef = useRef(0);
  const failuresRef = useRef(0);
  /** 活跃 SSE 订阅：切会话/卸载时关掉，避免跨会话串流。 */
  const streamRef = useRef<EventSource | null>(null);
  /** 本轮回复已结束的门闩：done 后屏蔽 state.partial 旧快照，避免思考块闪回展开。 */
  const streamDoneRef = useRef(false);

  const applyRevealed = useCallback((next: RevealMap) => {
    revealedRef.current = next;
    setRevealed(next);
  }, []);

  const syncReveal = useCallback((serverEntries: PiEntry[]) => {
    const {revealed: next, seen} = syncRevealProgress(
      serverEntries,
      revealedRef.current,
      seenRef.current,
      !initializedRef.current,
    );
    initializedRef.current = true;
    seenRef.current = seen;
    if (next !== revealedRef.current) applyRevealed(next);
  }, [applyRevealed]);

  /** 返回 true 表示可以停表；宽限窗与连续失败数在这里统一裁决。 */
  const loadState = useCallback(async (id: string): Promise<boolean> => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiState(id), {cache: "no-store"});
      if (!res.ok) {
        if (res.status === 409) {
          // 刚提交时 D1 已有回执但 DO transcript 还没写完，409 是瞬态。
          // 宽限窗内静默续轮询；超窗才提示并停，避免每 2 秒刷一条 toast。
          if (shouldStopOnTranscriptMissing(Date.now(), pollUntilRef.current)) {
            showToast(t("errors.pi.transcriptMissing"), "error");
            return true;
          }
          return false;
        }
        failuresRef.current += 1;
        return failuresRef.current >= MAX_POLL_FAILURES;
      }
      failuresRef.current = 0;
      const data = (await res.json()) as StateResponse;
      // pi-durable 的 entries() 默认 newest-first；翻成正序才与 talorys 一致。
      const nextEntries = [...(data.entries ?? [])].reverse();
      entriesRef.current = nextEntries;
      setEntries(nextEntries);
      syncReveal(nextEntries);
      setState(data.state ?? null);
      // ADR-0098：身份来自 pi_session 的专用列，刷新与切会话都能回显；空串 = 内置默认。
      setSelectedAgentId(data.agent?.presetId ?? "");
      const assistantCount = nextEntries.filter((entry) => entry.role === "assistant").length;
      const replyLanded = assistantCount > replyBaselineRef.current;
      return shouldStopPolling({
        now: Date.now(),
        pollUntil: pollUntilRef.current,
        busy: data.state?.busy === true,
        pendingCount: data.state?.pending?.length ?? 0,
        replyLanded,
      });
    } catch {
      failuresRef.current += 1;
      return failuresRef.current >= MAX_POLL_FAILURES;
    }
  }, [syncReveal, t]);

  /** 提交/继续后可能已经停表，这里保证 interval 一定活着。 */
  const ensurePolling = useCallback((id: string) => {
    if (timer.current) return;
    timer.current = setInterval(() => {
      void loadState(id).then((done) => {
        if (done && timer.current) {
          clearInterval(timer.current);
          timer.current = null;
        }
      });
    }, POLL_INTERVAL_MS);
  }, [loadState]);

  /** 关掉活跃 SSE 订阅并清流式快照。 */
  const closeStream = useCallback(() => {
    streamRef.current?.close();
    streamRef.current = null;
    setStream(null);
  }, []);

  /**
   * 开 SSE 订阅（ADR-0083）：收 pi.live partial 全量快照实时更新 stream；done=true
   * 表示 run 结束、partial 已转正为 transcript 的 assistant entry，拉一次全量 entries
   * 并关流。SSE 建立失败/断开时静默回落既有 2s 轮询（轮询链路保留不动）。
   */
  const startStream = useCallback((id: string) => {
    closeStream();
    streamDoneRef.current = false;
    let source: EventSource;
    try {
      source = new EventSource(ADMIN_URLS.ajaxPiStream(id));
    } catch (error) {
      console.warn("[pi:stream] EventSource 不可用，回落 2s 轮询", error);
      return;
    }
    streamRef.current = source;
    source.onmessage = (event) => {
      let data: PiStreamEvent;
      try {
        data = JSON.parse(event.data) as PiStreamEvent;
      } catch (error) {
        console.warn("[pi:stream] 忽略非法 SSE 帧", error);
        return;
      }
      const failure = data.runFailure?.message || (data.runFailure?.reason ? String(data.runFailure.reason) : "");
      setStream({thinking: data.thinking, text: data.text, failure});
      if (data.done) {
        streamDoneRef.current = true;
        source.close();
        streamRef.current = null;
        setStream(null);
        // partial 已转正为 transcript：拉全量 entries 渲染最终回复（走打字机），
        // 并让轮询据 replyLanded 停表。
        void loadState(id);
      }
    };
    // onerror：EventSource 自动重连期间旧快照会挡住 state.partial 兜底，故立即清流；
    // 彻底失败（端点 4xx/5xx、readyState=CLOSED）再清掉引用停止重连。
    source.onerror = () => {
      setStream(null);
      if (source.readyState === EventSource.CLOSED) {
        streamRef.current = null;
      }
    };
  }, [closeStream, loadState]);

  useEffect(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    // 切换会话重置逐字进度与已见集合，避免把上个会话的 id 状态带过来。
    seenRef.current = new Set();
    initializedRef.current = false;
    replyBaselineRef.current = 0;
    pollUntilRef.current = 0;
    failuresRef.current = 0;
    stickToBottom.current = true;
    streamDoneRef.current = false;
    applyRevealed({});
    if (!currentId) {
      entriesRef.current = [];
      setEntries([]);
      setState(null);
      return;
    }
    void loadState(currentId);
    ensurePolling(currentId);
    return () => {
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
      // 切会话/卸载关掉 SSE，避免上个会话的流式快照串到新会话。
      closeStream();
    };
  }, [currentId, ensurePolling, loadState, applyRevealed, closeStream]);

  // 模型可选项（owner 级）：进页面加载一次。拉不到不打断对话，下拉仅剩「自动」。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch(ADMIN_URLS.ajaxPiModels(), {cache: "no-store"});
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {entries: PiModelOption[]};
        if (alive) setModels(data.entries ?? []);
      } catch {
        if (alive) setModels([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // ADR-0097：下拉走窄端点（守 pi-chat:read，只返 id / name / description），
  // 全量预设端点只授超管。拉不到不打断对话，下拉仅剩「默认助手」。
  // ADR-0098：响应另带 defaultPreset，用来把首项标成「默认助手 · <名称>」。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch(ADMIN_URLS.ajaxPiAgentOptions(), {cache: "no-store"});
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          entries: PiAgentOption[];
          defaultPreset: PiAgentOption | null;
        };
        if (alive) {
          setAgents(data.entries ?? []);
          setDefaultPreset(data.defaultPreset ?? null);
        }
      } catch {
        if (alive) {
          setAgents([]);
          setDefaultPreset(null);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 打字机：单一稳定 interval，随会话启停；每 tick 只读 ref 镜像推进，
  // 不把 revealed/entries 放进依赖，避免每 25ms 重建 ticker 与轮询抢渲染。
  useEffect(() => {
    if (!currentId) return;
    const ticker = setInterval(() => {
      const next = advanceReveal(entriesRef.current, revealedRef.current);
      if (next !== revealedRef.current) applyRevealed(next);
    }, TYPEWRITER_INTERVAL_MS);
    return () => clearInterval(ticker);
  }, [currentId, applyRevealed]);

  // 会话行菜单点外部即关闭（参照 talorys ConversationList 的行为）。
  // 守卫：pointerdown 落在已打开的菜单容器内不关。否则 pointerdown（document
  // 监听）先于 click 触发，菜单项被卸载成 detached 节点，React 合成事件按
  // 委派到根容器找 target 的 fiber 时丢弃它，菜单项 onClick 不执行 = 重命名/
  // 删除点不动。
  useEffect(() => {
    if (!menuId) return;
    const close = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setMenuId("");
    };
    document.addEventListener("pointerdown", close);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuId("");
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuId]);

  // 消息到达 / 逐字推进时滚到底；用户上翻阅读时不抢滚动位置。
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [entries, revealed]);

  // composer 自动增高，与 talorys 一致（上限 200px）。
  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  /** 提交后开宽限窗并重启轮询，保证新回复无需手动刷新即可出现。 */
  const beginAwaitReply = useCallback((id: string) => {
    replyBaselineRef.current = entriesRef.current.filter((entry) => entry.role === "assistant").length;
    pollUntilRef.current = Date.now() + POLL_GRACE_MS;
    failuresRef.current = 0;
    stickToBottom.current = true;
    ensurePolling(id);
    startStream(id);
  }, [ensurePolling, startStream]);

  /** POST 一个新会话；失败返回 null，由调用方决定提示还是抛出。 */
  const createSessionRow = useCallback(async (): Promise<PiSessionAdmin | null> => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPi(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({title: `Pi ${new Date().toLocaleString()}`}),
      });
      if (!res.ok) return null;
      return (await res.json()) as PiSessionAdmin;
    } catch {
      return null;
    }
  }, []);

  const createSession = useCallback(async () => {
    const session = await createSessionRow();
    if (!session) {
      showToast(t("common.networkError"), "error");
      return;
    }
    setSelectedModel(null);
    onSelect(session.id);
    onRefreshSessions();
  }, [createSessionRow, onRefreshSessions, onSelect, t]);

  const renameSession = useCallback(async () => {
    if (!renaming || !renaming.title.trim()) return;
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiSession(renaming.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({title: renaming.title.trim()}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setRenaming(null);
      onRefreshSessions();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [onRefreshSessions, renaming, t]);

  const deleteSession = useCallback(async () => {
    if (!deleting) return;
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiSession(deleting.id), {method: "DELETE"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDeleting(null);
      if (deleting.id === currentId) onSelect("");
      onRefreshSessions();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [currentId, deleting, onRefreshSessions, onSelect, t]);

  const copyReply = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(""), 1500);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [t]);

  /** 切换会话时清掉显式选择，让下拉回落到该会话自己的模型。 */
  const selectSession = useCallback((id: string) => {
    setSelectedModel(null);
    onSelect(id);
  }, [onSelect]);

  /** 当前会话的模型键（下拉回显）；停在 Workers AI 默认模型时视作「自动」。 */
  const sessionModelKey = (() => {
    const modelId = sessions.find((session) => session.id === currentId)?.modelId;
    if (!modelId) return "";
    const option = models.find((entry) => entry.id === modelId);
    // 默认模型 = 提交时 ensurePreferredModel 会优先切第三方的状态，显示「自动」
    // 才与实际行为一致；显式选过默认模型则由 selectedModel 覆盖显示。
    return option && !option.isDefault ? modelOptionValue(option) : "";
  })();

  /** AdminSelect 的选项：第一项「自动」回落到会话默认，其余为全站可用模型。 */
  const modelSelectOptions: ModelSelectOption[] = [
    {value: "", label: t("pi.ui.modelAuto"), provider: "", modelId: ""},
    ...models.map((option) => ({
      value: modelOptionValue(option),
      label: `${option.label}${option.isDefault ? ` ${t("pi.ui.modelDefaultSuffix")}` : ""}`,
      provider: option.provider,
      modelId: option.id,
    })),
  ];
  const modelSelectValue = modelSelectOptions.find(
    (option) => option.value === (selectedModel ? modelOptionValue(selectedModel) : sessionModelKey),
  ) ?? modelSelectOptions[0] ?? null;

  /**
   * ADR-0096 / ADR-0098：第一项「默认助手」= 跟随全局默认，有默认预设时带上它的名称，
   * 让用户知道实际是谁在回答；其余为启用的预设。
   */
  const defaultAgentLabel = defaultPreset
    ? `${t("pi.agents.defaultAgent")} · ${defaultPreset.name}`
    : t("pi.agents.defaultAgent");
  const agentSelectOptions: AdminSelectOption[] = [
    {value: "", label: defaultAgentLabel},
    ...agents.map((preset) => ({value: preset.id, label: preset.name})),
  ];
  const agentSelectValue = agentSelectOptions.find(
    (option) => option.value === selectedAgentId,
  ) ?? agentSelectOptions[0] ?? null;

  /**
   * 把选定 agent 应用到当前会话；切换不动会话数据，只换人设与工具子集。
   * 选「默认助手」发 DELETE 清身份（ADR-0098 D5），其余发 POST 写预设身份。
   */
  const pickAgent = useCallback(async (presetId: string) => {
    if (!currentId || busy) return;
    try {
      const url = ADMIN_URLS.ajaxPiSessionAgent(currentId);
      const res = presetId
        ? await fetch(url, {
          method: "POST",
          headers: {"content-type": "application/json"},
          body: JSON.stringify({presetId}),
        })
        : await fetch(url, {method: "DELETE"});
      if (!res.ok) {
        showToast(await readErrorMessage(res, t("common.networkError")), "error");
        return;
      }
      setSelectedAgentId(presetId);
      showToast(t("common.updated"), "success");
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [busy, currentId, t]);

  /** 把选定模型应用到会话；失败交给调用方决定是否继续（提交场景会中止）。 */
  const setSessionModel = useCallback(async (
    sessionId: string,
    choice: {provider: string; id: string},
  ): Promise<boolean> => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiModel(sessionId), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify(choice),
      });
      if (!res.ok) {
        showToast(await readErrorMessage(res, t("common.networkError")), "error");
        return false;
      }
      return true;
    } catch {
      showToast(t("common.networkError"), "error");
      return false;
    }
  }, [t]);

  /** 切回「自动」：恢复默认模型并清偏好标记，下一次提交重新选第三方。 */
  const resetSessionModel = useCallback(async (sessionId: string) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiModel(sessionId), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({auto: true}),
      });
      if (!res.ok) {
        showToast(await readErrorMessage(res, t("common.networkError")), "error");
        return;
      }
      showToast(t("pi.ui.modelAutoApplied"), "success");
      onRefreshSessions();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [onRefreshSessions, t]);

  /** 下拉切换：有会话时立即应用；新会话先记下，提交前应用。 */
  const pickModel = useCallback((option: ModelSelectOption) => {
    if (option.value === "") {
      setSelectedModel(null);
      if (!currentId) return;
      void resetSessionModel(currentId);
      return;
    }
    const choice = {provider: option.provider, id: option.modelId};
    setSelectedModel(choice);
    if (!currentId) return;
    void setSessionModel(currentId, choice).then((ok) => {
      if (ok) {
        showToast(t("pi.ui.modelSwitched"), "success");
        onRefreshSessions();
      }
    });
  }, [currentId, onRefreshSessions, resetSessionModel, setSessionModel, t]);

  const submit = useCallback(async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      // 列表为空或未激活会话时：发送前先自动新建一个会话（需求：无激活列表也
      // 能直接发送，发送后自动出现在会话列表）。
      let targetId = currentId;
      if (!targetId) {
        const session = await createSessionRow();
        if (!session) throw new Error("create session failed");
        targetId = session.id;
        onSelect(targetId);
        onRefreshSessions();
      }
      // 手动选了模型：提交前先应用到会话（新会话也在此覆盖），失败就中止发送。
      if (selectedModel) {
        const ok = await setSessionModel(targetId, selectedModel);
        if (!ok) return;
        onRefreshSessions();
      }
      const operationId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      beginAwaitReply(targetId);
      const res = await fetch(ADMIN_URLS.ajaxPiPrompt(targetId), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({text: value, operationId}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await res.json() as PiSubmitReceipt;
      setText("");
      void loadState(targetId);
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }, [beginAwaitReply, busy, createSessionRow, currentId, loadState, onRefreshSessions, onSelect, selectedModel, setSessionModel, t, text]);

  /** turn_limit 后的「继续」：无新输入，重跑现有 transcript（方案 §13）。 */
  const continueRun = useCallback(async () => {
    if (!currentId || busy) return;
    setBusy(true);
    try {
      beginAwaitReply(currentId);
      const res = await fetch(ADMIN_URLS.ajaxPiContinue(currentId), {method: "POST"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      void loadState(currentId);
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }, [beginAwaitReply, busy, currentId, loadState, t]);

  const turnLimitHit = state?.live?.runFailure?.reason === "turn_limit";
  const displayEntries = entries.map((entry) => ({
    ...entry,
    text: displayText(entry, revealed),
  }));
  // done 后门闩置位：此时 transcript 尚未落盘、末尾仍是 user，别再闪「正在思考」三点。
  const thinking = state?.busy === true && !streamDoneRef.current &&
    displayEntries[displayEntries.length - 1]?.role !== "assistant";
  // 生成中的实时快照：优先 SSE（~100ms）；SSE 不可用回落到轮询时，用 state.partial
  // （busy 时 readState 带回的思考/正文累积）照样能展开思考、实时显示正文，而不是只剩三个点。
  const livePartial = state && state.busy && !streamDoneRef.current ? state.partial : null;
  const liveView = stream ?? (livePartial &&
    (livePartial.thinking.trim() !== "" || livePartial.text.trim() !== "")
    ? {thinking: livePartial.thinking, text: livePartial.text, failure: ""}
    : null);
  const streaming = liveView !== null &&
    (liveView.thinking.trim() !== "" || liveView.text.trim() !== "" || liveView.failure !== "");
  const filteredSessions = sessions.filter((session) =>
    (session.title || t("pi.ui.sessionUntitled")).toLowerCase().includes(sessionQuery.trim().toLowerCase()),
  );
  const relative = (value: string) => formatPiRelative(value, piRelativeLabels(t));

  return (
    <div className="flex min-h-[32rem] flex-col lg:h-[calc(100svh-7.5rem)] lg:flex-row lg:items-stretch">
      {/* 会话列表：唯一一份（对话子页左栏；ADR-0078 拆分后 PiApp 已删） */}
      <aside className="flex w-full shrink-0 flex-col lg:w-64 lg:border-r lg:border-border">
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <h2 className="truncate text-sm font-medium">{t("pi.ui.tabChat")}</h2>
          <Button type="button" size="icon-sm" aria-label={t("pi.ui.newSession")} onClick={() => void createSession()}>
            <Plus />
          </Button>
        </div>
        <div className="p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={sessionQuery}
              onChange={(event) => setSessionQuery(event.target.value)}
              placeholder={t("pi.ui.searchHistory")}
              className="h-9 pl-8 text-sm"
              aria-label={t("pi.ui.searchHistory")}
            />
          </div>
        </div>
        <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3" aria-label={t("pi.ui.tabChat")}>
          {filteredSessions.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">{t("pi.ui.emptyConversation")}</p>
          ) : (
            filteredSessions.map((session) => (
              <div key={session.id} className="group relative">
                <button
                  type="button"
                  onClick={() => selectSession(session.id)}
                  className={`flex w-full flex-col rounded-lg px-3 py-2 pr-9 text-left transition-colors ${
                    session.id === currentId
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  }`}
                >
                  <span className="w-full truncate text-sm">{session.title || t("pi.ui.sessionUntitled")}</span>
                  <span className="text-xs text-muted-foreground">{relative(session.updatedAt)}</span>
                </button>
                <button
                  type="button"
                  aria-label={`${t("pi.ui.sessionRename")} · ${t("pi.ui.sessionRemove")}`}
                  aria-expanded={menuId === session.id}
                  onClick={(event) => {
                    event.stopPropagation();
                    setMenuId((current) => (current === session.id ? "" : session.id));
                  }}
                  className="absolute right-1.5 top-2 rounded-md p-1 text-muted-foreground opacity-100 hover:bg-border hover:text-foreground md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
                >
                  <MoreHorizontal className="size-4" />
                </button>
                {menuId === session.id ? (
                  <div
                    ref={menuRef}
                    className="absolute right-1 top-9 z-10 w-32 rounded-lg border bg-card py-1 shadow-lg animate-fade-in"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted"
                      onClick={() => {
                        setRenaming({id: session.id, title: session.title});
                        setMenuId("");
                      }}
                    >
                      <Pencil className="size-3.5" /> {t("pi.ui.sessionRename")}
                    </button>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-sm text-destructive hover:bg-destructive/10"
                      onClick={() => {
                        setDeleting(session);
                        setMenuId("");
                      }}
                    >
                      <Trash2 className="size-3.5" /> {t("pi.ui.sessionRemove")}
                    </button>
                  </div>
                ) : null}
              </div>
            ))
          )}
        </nav>
      </aside>

      {/* 主区：固定头 → 消息滚动区 → 底部 composer（talorys 顺序） */}
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3 md:px-4">
          <span className="min-w-0 truncate text-sm font-medium">
            {sessions.find((session) => session.id === currentId)?.title || t("pi.ui.sessionUntitled")}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t("pi.ui.newSession")}
              className="lg:hidden"
              onClick={() => void createSession()}
            >
              <Plus />
            </Button>
          </div>
        </div>

        {turnLimitHit ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-3 py-2 text-sm md:px-4">
            <span className="text-muted-foreground">{t("pi.ui.turnLimitHint")}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void continueRun()} disabled={busy}>
              {t("pi.ui.continueRun")}
            </Button>
          </div>
        ) : null}

        <div
          ref={scrollRef}
          onScroll={(event) => {
            const el = event.currentTarget;
            stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {displayEntries.length === 0 && !thinking && !streaming ? (
            <ChatWelcome
              t={t}
              sessions={sessions}
              onPick={(text) => {
                setText(text);
                composerRef.current?.focus();
              }}
              onSelect={selectSession}
            />
          ) : (
            <div className="w-full space-y-6 px-4 py-5 md:px-6">
              {displayEntries.map((entry, index) => {
                // 只渲染 user / assistant 两种气泡；system、tool 等内部条目
                // （工具定义、工具结果）不占气泡，避免出现多余的「空思考」气泡。
                if (entry.role === "user") {
                  return (
                    <div key={`${entry.id}-${index}`} className="flex justify-end gap-3">
                      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-primary/10 px-4 py-2.5 text-[15px] leading-6">
                        {entry.text}
                      </div>
                      {/* 用户头像贴右侧，与左侧 AI 机器人头像对称 */}
                      <div className="mt-0.5 flex size-12 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                        <User className="size-7" />
                      </div>
                    </div>
                  );
                }
                if (entry.role !== "assistant") return null;
                return (
                  <div key={`${entry.id}-${index}`} className="group flex gap-3">
                    <div className="mt-0.5 flex size-12 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                      <Bot className="size-7" />
                    </div>
                    <div className="min-w-0 flex-1">
                      {entry.text || entry.thinking.trim() ? (
                        <>
                          <ThinkingBlock text={entry.thinking} t={t} />
                          {entry.text ? <AdminMarkdownPreview source={entry.text} variant="bare" skipHtml /> : null}
                          {entry.text ? (
                            <button
                              type="button"
                              onClick={() => void copyReply(entry.id, entry.text)}
                              className="mt-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground opacity-100 transition-opacity hover:bg-muted hover:text-foreground md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100"
                              aria-label={t("pi.ui.copyReply")}
                            >
                              {copiedId === entry.id ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                              {copiedId === entry.id ? t("pi.ui.copied") : t("pi.ui.copyReply")}
                            </button>
                          ) : null}
                        </>
                      ) : (
                        <ThinkingDots />
                      )}
                    </div>
                  </div>
                );
              })}
              {streaming ? (
                <div className="flex gap-3">
                  <div className="mt-0.5 flex size-12 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                    <Bot className="size-7" />
                  </div>
                  <div className="min-w-0 flex-1">
                    {liveView!.thinking.trim() ? (
                      <ThinkingBlock text={liveView!.thinking} streaming t={t} />
                    ) : null}
                    {liveView!.text.trim() ? (
                      <div className="whitespace-pre-wrap break-words text-[15px] leading-6">
                        {liveView!.text}
                      </div>
                    ) : null}
                    {liveView!.failure ? (
                      <p className="text-sm text-destructive">{liveView!.failure}</p>
                    ) : null}
                    {!liveView!.text.trim() && !liveView!.thinking.trim() && !liveView!.failure ? (
                      <ThinkingDots label={t("pi.ui.thinking")} />
                    ) : null}
                  </div>
                </div>
              ) : thinking ? (
                <div className="flex gap-3">
                  <div className="mt-0.5 flex size-12 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                    <Bot className="size-7" />
                  </div>
                  <ThinkingDots label={t("pi.ui.thinking")} />
                </div>
              ) : null}
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-border bg-muted/20 px-3 pb-3 pt-2 md:px-6">
          <div className="w-full">
            {/* 输入卡片只装 textarea + 发送键：textarea 撑满整卡（talorys composer 形态）；
                模型选择与提示行移到卡片外下方，不再占用卡片底部空间。 */}
            <div className="flex items-end gap-2 rounded-2xl border bg-card p-2 shadow-xs transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
              <Textarea
                ref={composerRef}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void submit();
                  }
                }}
                rows={1}
                maxLength={16000}
                className="max-h-[200px] min-h-10 flex-1 resize-none rounded-none border-0 bg-transparent px-2 py-2 text-[15px] leading-6 shadow-none outline-none focus-visible:border-0 focus-visible:ring-0 focus-visible:shadow-none"
                placeholder={t("pi.ui.promptPlaceholder")}
                aria-label={t("pi.ui.promptPlaceholder")}
              />
              <Button
                type="button"
                size="icon"
                className="rounded-xl"
                disabled={busy || text.trim() === ""}
                onClick={() => void submit()}
              >
                <ArrowUp />
              </Button>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground sm:max-w-[18rem]">
                <Cpu className="size-3.5 shrink-0" />
                <span className="shrink-0">{t("pi.ui.modelLabel")}</span>
                <div className="min-w-0 flex-1">
                  <AdminSelect
                    ariaLabel={t("pi.ui.modelLabel")}
                    disabled={busy}
                    options={modelSelectOptions}
                    value={modelSelectValue}
                    onChange={(option) => pickModel(option)}
                  />
                </div>
              </div>
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground sm:max-w-[14rem]">
                <Bot className="size-3.5 shrink-0" />
                <span className="shrink-0">{t("pi.agents.currentAgent")}</span>
                <div className="min-w-0 flex-1">
                  <AdminSelect
                    ariaLabel={t("pi.agents.selectAgent")}
                    disabled={busy || !currentId}
                    options={agentSelectOptions}
                    value={agentSelectValue}
                    onChange={(option) => void pickAgent(option.value)}
                  />
                </div>
              </div>
              <p className="hidden text-[11px] text-muted-foreground md:block">{t("pi.ui.chatHint")}</p>
            </div>
          </div>
        </div>
      </section>

      <AdminDialog
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open) setRenaming(null);
        }}
        title={t("pi.ui.sessionRename")}
      >
        <div className="grid gap-3 p-4">
          <Input
            value={renaming?.title ?? ""}
            onChange={(event) =>
              setRenaming((current) => (current ? {...current, title: event.target.value} : current))
            }
            placeholder={t("pi.ui.sessionTitlePlaceholder")}
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setRenaming(null)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={!renaming?.title.trim()} onClick={() => void renameSession()}>
              {t("common.save")}
            </Button>
          </div>
        </div>
      </AdminDialog>

      <AdminDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t("pi.ui.sessionRemove")}
      >
        <div className="grid gap-3 p-4">
          <p className="text-sm text-muted-foreground">
            {t("pi.ui.sessionRemoveConfirm", {title: deleting?.title || t("pi.ui.sessionUntitled")})}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDeleting(null)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" variant="destructive" onClick={() => void deleteSession()}>
              {t("pi.ui.sessionRemove")}
            </Button>
          </div>
        </div>
      </AdminDialog>
    </div>
  );
}

/**
 * 空会话欢迎页（参照 talorys EmptyChat）：Logo + 时段问候 + 4 条建议 + 最近会话。
 * 建议只把文案填进 composer（不自动提交），最近会话走 onSelect 切换。
 */
function ChatWelcome({
  t,
  sessions,
  onPick,
  onSelect,
}: {
  t: ReturnType<typeof useTranslation>["t"];
  sessions: PiSessionAdmin[];
  onPick: (text: string) => void;
  onSelect: (id: string) => void;
}) {
  const hour = new Date().getHours();
  const greeting = hour < 12
    ? t("pi.ui.chatGreetingMorning")
    : hour < 18
      ? t("pi.ui.chatGreetingAfternoon")
      : t("pi.ui.chatGreetingEvening");
  const suggestions = [
    t("pi.ui.chatSuggestion1"),
    t("pi.ui.chatSuggestion2"),
    t("pi.ui.chatSuggestion3"),
    t("pi.ui.chatSuggestion4"),
  ];
  const relative = (value: string) => formatPiRelative(value, piRelativeLabels(t));
  return (
    <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center px-5 py-10 animate-fade-in">
      <div className="flex items-center gap-3 text-muted-foreground">
        <Sparkles className="size-8" />
        <span className="text-sm font-medium">Pi</span>
      </div>
      <h2 className="mt-6 text-3xl font-semibold tracking-tight md:text-4xl">{greeting}.</h2>
      <p className="mt-2 text-lg text-muted-foreground">{t("pi.ui.chatWelcomeSubtitle")}</p>
      <div className="mt-8 grid gap-2 sm:grid-cols-2">
        {suggestions.map((text) => (
          <button
            key={text}
            type="button"
            onClick={() => onPick(text)}
            className="rounded-xl border bg-card px-4 py-3 text-left text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            {text}
          </button>
        ))}
      </div>
      {sessions.length > 0 ? (
        <div className="mt-10">
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {t("pi.ui.recentConversations")}
          </h3>
          <ul className="space-y-0.5">
            {sessions.slice(0, 4).map((session) => (
              <li key={session.id}>
                <button
                  type="button"
                  onClick={() => onSelect(session.id)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <span className="truncate">{session.title || t("pi.ui.sessionUntitled")}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{relative(session.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
