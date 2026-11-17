/**
 * Pi 助手 · 对话 tab（ADR-0077 T02）：会话列表 + 消息流 + prompt 提交 +
 * 2 秒 state 轮询（空闲自停；409 快照丢失停轮询防每 2 秒刷 toast）。
 */

import {useCallback, useEffect, useRef, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Button} from "@/components/ui/button";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {
  PiAgentState,
  PiEntry,
  PiSessionAdmin,
  PiSubmitReceipt,
} from "@/shared/Pi";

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

export function PiChatTab({sessions, currentId, onSelect, onRefreshSessions}: Props) {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiEntry[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<PiAgentState | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadState = useCallback(async (id: string) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiState(id), {cache: "no-store"});
      if (!res.ok) {
        if (res.status === 409) {
          showToast(t("errors.pi.transcriptMissing"), "error");
          // 快照丢失是持久态，继续轮询只会每 2 秒重复一条 toast，故停止。
          return true;
        }
        return false;
      }
      const data = (await res.json()) as StateResponse;
      setEntries(data.entries ?? []);
      setState(data.state ?? null);
      return !data.state?.busy && (data.state?.pending?.length ?? 0) === 0;
    } catch {
      return true;
    }
  }, [t]);

  useEffect(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    if (!currentId) {
      setEntries([]);
      setState(null);
      return;
    }
    void loadState(currentId);
    timer.current = setInterval(() => {
      void loadState(currentId).then((done) => {
        if (done && timer.current) {
          clearInterval(timer.current);
          timer.current = null;
        }
      });
    }, 2000);
    return () => {
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
    };
  }, [currentId, loadState]);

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

  const submit = useCallback(async () => {
    const value = text.trim();
    if (!value || !currentId || busy) return;
    setBusy(true);
    try {
      const operationId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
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
  }, [busy, currentId, loadState, t, text]);

  /** turn_limit 后的「继续」：无新输入，重跑现有 transcript（方案 §13）。 */
  const continueRun = useCallback(async () => {
    if (!currentId || busy) return;
    setBusy(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiContinue(currentId), {method: "POST"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      void loadState(currentId);
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }, [busy, currentId, loadState, t]);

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

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-muted-foreground">
          {sessions.find((session) => session.id === currentId)?.title ||
            t("pi.ui.sessionUntitled")}
        </span>
        <div className="flex gap-2">
          {currentId ? (
            <Button type="button" variant="outline" onClick={() => void applyModel()} disabled={busy}>
              {t("pi.ui.applyModel")}
            </Button>
          ) : null}
          <Button type="button" onClick={() => void createSession()}>
            {t("pi.ui.newSession")}
          </Button>
        </div>
      </div>
      {turnLimitHit ? (
        <div className="flex items-center gap-2 rounded-md border bg-muted p-2 text-sm">
          <span className="text-muted-foreground">{t("pi.ui.turnLimitHint")}</span>
          <Button type="button" variant="outline" onClick={() => void continueRun()} disabled={busy}>
            {t("pi.ui.continueRun")}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-col gap-2 rounded-[14px] border bg-card p-5 shadow-xs">
        {entries.length === 0 ? (
          <p className="text-muted-foreground">{t("pi.ui.emptyConversation")}</p>
        ) : (
          entries.map((entry, index) => (
            <div
              key={`${entry.id}-${index}`}
              className={`rounded-md p-2 ${entry.role === "user" ? "ml-auto bg-primary/10" : "mr-auto bg-muted"}`}
            >
              {entry.text}
            </div>
          ))
        )}
      </div>
      <div className="flex gap-2">
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          className="min-h-[80px] flex-1 rounded-md border bg-background p-2"
          placeholder={t("pi.ui.promptPlaceholder")}
        />
        <Button type="button" onClick={() => void submit()} disabled={busy || !currentId}>
          {t("pi.ui.send")}
        </Button>
      </div>
    </div>
  );
}
