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

import {ArrowUp, Bot, Check, Copy, MoreHorizontal, Pencil, Plus, Search, Sparkles, Trash2} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import AdminMarkdownPreview from "@/components/admin/shared/AdminMarkdownPreview";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {
  PiAgentState,
  PiEntry,
  PiSessionAdmin,
  PiSubmitReceipt,
} from "@/shared/Pi";
import {formatPiRelative, piRelativeLabels} from "./piFormat";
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
  /** 已复制回复的消息 id，1.5 秒后复原，用于切换图标。 */
  const [copiedId, setCopiedId] = useState("");
  /** 每条 assistant 消息已揭示的字符数：新消息从 0 开始逐字，历史消息初次加载即全文。 */
  const [revealed, setRevealed] = useState<RevealMap>({});
  const seenRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const stickToBottom = useRef(true);
  // 打字机用 ref 镜像最新值：ticker 是单一稳定 interval，只读 ref，
  // 不随 revealed/entries 的重渲染重建，避免轮询与逐字更新互相打断。
  const entriesRef = useRef<PiEntry[]>([]);
  const revealedRef = useRef<RevealMap>({});
  const pollUntilRef = useRef(0);
  const replyBaselineRef = useRef(0);
  const failuresRef = useRef(0);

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
    };
  }, [currentId, ensurePolling, loadState, applyRevealed]);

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
  useEffect(() => {
    if (!menuId) return;
    const close = () => setMenuId("");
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
  }, [ensurePolling]);

  const createSession = useCallback(async () => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPi(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({title: `Pi ${new Date().toLocaleString()}`}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const session = (await res.json()) as PiSessionAdmin;
      onSelect(session.id);
      onRefreshSessions();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [onRefreshSessions, onSelect, t]);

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

  const submit = useCallback(async () => {
    const value = text.trim();
    if (!value || !currentId || busy) return;
    setBusy(true);
    try {
      const operationId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      beginAwaitReply(currentId);
      const res = await fetch(ADMIN_URLS.ajaxPiPrompt(currentId), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({text: value, operationId}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await res.json() as PiSubmitReceipt;
      setText("");
      void loadState(currentId);
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }, [beginAwaitReply, busy, currentId, loadState, t, text]);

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

  /** 把部署当前的默认模型应用到会话（方案 §17-A1，D1 侧同步在 DO 内完成）。 */
  const applyModel = useCallback(async () => {
    if (!currentId || busy) return;
    setBusy(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiModel(currentId), {method: "POST"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      showToast(t("pi.ui.modelApplied"), "success");
      onRefreshSessions();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }, [busy, currentId, onRefreshSessions, t]);

  const turnLimitHit = state?.live?.runFailure?.reason === "turn_limit";
  const displayEntries = entries.map((entry) => ({
    ...entry,
    text: displayText(entry, revealed),
  }));
  const thinking = state?.busy === true && displayEntries[displayEntries.length - 1]?.role !== "assistant";
  const filteredSessions = sessions.filter((session) =>
    (session.title || t("pi.ui.sessionUntitled")).toLowerCase().includes(sessionQuery.trim().toLowerCase()),
  );
  const relative = (value: string) => formatPiRelative(value, piRelativeLabels(t));

  return (
    <div className="flex min-h-[32rem] flex-col lg:flex-row lg:items-stretch">
      {/* 会话列表：唯一一份（PiApp 左栏只放 9 个 tab） */}
      <aside className="flex w-full shrink-0 flex-col lg:w-64 lg:border-r lg:border-border">
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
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
                  onClick={() => onSelect(session.id)}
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
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3 md:px-4">
          <span className="min-w-0 truncate text-sm font-medium">
            {sessions.find((session) => session.id === currentId)?.title || t("pi.ui.sessionUntitled")}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {currentId ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => void applyModel()} disabled={busy}>
                {t("pi.ui.applyModel")}
              </Button>
            ) : null}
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
          {displayEntries.length === 0 && !thinking ? (
            <ChatWelcome
              t={t}
              sessions={sessions}
              onPick={(text) => {
                setText(text);
                composerRef.current?.focus();
              }}
              onSelect={onSelect}
            />
          ) : (
            <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 md:px-6">
              {displayEntries.map((entry, index) =>
                entry.role === "user" ? (
                  <div key={`${entry.id}-${index}`} className="flex justify-end">
                    <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-muted px-4 py-2.5 text-[15px] leading-6">
                      {entry.text}
                    </div>
                  </div>
                ) : (
                  <div key={`${entry.id}-${index}`} className="group flex gap-3">
                    <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                      <Bot className="size-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      {entry.text ? (
                        <>
                          <AdminMarkdownPreview source={entry.text} variant="bare" skipHtml />
                          <button
                            type="button"
                            onClick={() => void copyReply(entry.id, entry.text)}
                            className="mt-1 inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground opacity-100 transition-opacity hover:bg-muted hover:text-foreground md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100"
                            aria-label={t("pi.ui.copyReply")}
                          >
                            {copiedId === entry.id ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                            {copiedId === entry.id ? t("pi.ui.copied") : t("pi.ui.copyReply")}
                          </button>
                        </>
                      ) : (
                        <ThinkingDots />
                      )}
                    </div>
                  </div>
                ),
              )}
              {thinking ? (
                <div className="flex gap-3">
                  <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                    <Bot className="size-3.5" />
                  </div>
                  <ThinkingDots label={t("pi.ui.thinking")} />
                </div>
              ) : null}
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-border bg-background px-3 pb-3 pt-3 md:px-6">
          <div className="mx-auto flex w-full max-w-3xl items-end gap-2 rounded-2xl border bg-card p-2 shadow-xs focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30">
            <textarea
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
              className="max-h-[200px] min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-[15px] leading-6 focus:outline-none"
              placeholder={t("pi.ui.promptPlaceholder")}
              aria-label={t("pi.ui.promptPlaceholder")}
            />
            <Button
              type="button"
              size="icon"
              className="rounded-xl"
              disabled={busy || !currentId || text.trim() === ""}
              onClick={() => void submit()}
            >
              <ArrowUp />
            </Button>
          </div>
          <p className="mx-auto mt-2 hidden max-w-3xl text-center text-[11px] text-muted-foreground md:block">
            {t("pi.ui.chatHint")}
          </p>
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
