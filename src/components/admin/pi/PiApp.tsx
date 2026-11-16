/**
 * Pi 助手后台界面（ADR-0077）。T02 交付对话 tab：会话列表 + 消息流 +
 * prompt 提交 + 2 秒 state 轮询（停止条件 live.run 空且无 pending）。
 * 记忆/笔记（T03）、任务/提醒（T04）、审计/特例（T05）、provider（T06）后续加 tab。
 */

import {useCallback, useEffect, useRef, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {AdminTreeNavLayout} from "@/components/admin/shared/AdminTreeNavLayout";
import {Button} from "@/components/ui/button";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {
  PiAgentState,
  PiBoard,
  PiEntry,
  PiSessionAdmin,
  PiSubmitReceipt,
} from "@/shared/Pi";

interface StateResponse {
  state: PiAgentState;
  entries: PiEntry[];
}

/** adminPath 由页面壳传入以保持组件签名统一；URL 一律走 ADMIN_URLS（含 adminPath 前缀）。 */
interface PiAppProps {
  adminPath: string;
}

export default function PiApp(props: PiAppProps) {
  void props.adminPath;
  const {t} = useTranslation();
  const [sessions, setSessions] = useState<PiSessionAdmin[]>([]);
  const [currentId, setCurrentId] = useState<string>("");
  const [entries, setEntries] = useState<PiEntry[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPi(), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const board = (await res.json()) as PiBoard;
      setSessions(board.entries ?? []);
      setCurrentId((prev) => prev || board.entries?.[0]?.id || "");
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [t]);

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
      return !(data.state?.busy) && (data.state?.pending?.length ?? 0) === 0;
    } catch {
      return true;
    }
  }, [t]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    if (!currentId) return;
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
      setCurrentId(session.id);
      void loadSessions();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [loadSessions, t]);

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

  const nav = (
    <div className="flex flex-col gap-2">
      <Button type="button" onClick={() => void createSession()}>
        {t("pi.ui.newSession")}
      </Button>
      {sessions.map((session) => (
        <button
          key={session.id}
          type="button"
          onClick={() => setCurrentId(session.id)}
          className={`rounded-md border p-2 text-left ${session.id === currentId ? "bg-primary/10" : "bg-card"}`}
        >
          {session.title || t("pi.ui.sessionUntitled")}
        </button>
      ))}
    </div>
  );

  return (
    <AdminTreeNavLayout nav={nav}>
      <div className="flex flex-col gap-4">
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
          <Button type="button" onClick={() => void submit()} disabled={busy}>
            {t("pi.ui.send")}
          </Button>
        </div>
      </div>
    </AdminTreeNavLayout>
  );
}
