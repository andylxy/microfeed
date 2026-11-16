/**
 * Pi 助手后台界面（ADR-0077）。T06 后为 9 个 tab：对话 / 记忆 / 笔记 / 任务 /
 * 提醒 / 审计日志 / 规则待确认 / AI 提供商 / 用量。
 *
 * 数据各自在子 tab 内取：会话列表在这里持有（左侧 nav 用它），
 * 记忆、笔记、任务、提醒、审计、待确认、提供商、用量完全自持，互不干扰。
 */

import {useCallback, useEffect, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {AdminTreeNavLayout} from "@/components/admin/shared/AdminTreeNavLayout";
import {Button} from "@/components/ui/button";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {PiBoard, PiSessionAdmin} from "@/shared/Pi";
import {PiAuditTab} from "./PiAuditTab";
import {PiChatTab} from "./PiChatTab";
import {PiMemoryTab} from "./PiMemoryTab";
import {PiNotesTab} from "./PiNotesTab";
import {PiPendingActionsTab} from "./PiPendingActionsTab";
import {PiProviderTab} from "./PiProviderTab";
import {PiRuleTab} from "./PiRuleTab";
import {PiTaskTab} from "./PiTaskTab";
import {PiUsageTab} from "./PiUsageTab";

type PiTab = "chat" | "memory" | "notes" | "tasks" | "rules" | "audit" | "pending" | "providers" | "usage";

/** adminPath 由页面壳传入以保持组件签名统一；URL 一律走 ADMIN_URLS（含 adminPath 前缀）。 */
interface PiAppProps {
  adminPath: string;
}

export default function PiApp(props: PiAppProps) {
  void props.adminPath;
  const {t} = useTranslation();
  const [tab, setTab] = useState<PiTab>("chat");
  const [sessions, setSessions] = useState<PiSessionAdmin[]>([]);
  const [currentId, setCurrentId] = useState<string>("");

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

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const tabs: {key: PiTab; label: string}[] = [
    {key: "chat", label: t("pi.ui.tabChat")},
    {key: "memory", label: t("pi.ui.tabMemory")},
    {key: "notes", label: t("pi.ui.tabNotes")},
    {key: "tasks", label: t("pi.ui.tabTasks")},
    {key: "rules", label: t("pi.ui.tabRules")},
    {key: "audit", label: t("pi.ui.tabAudit")},
    {key: "pending", label: t("pi.ui.tabPending")},
    {key: "providers", label: t("pi.ui.tabProviders")},
    {key: "usage", label: t("pi.ui.tabUsage")},
  ];

  const nav = (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        {tabs.map((item) => (
          <Button
            key={item.key}
            type="button"
            variant={tab === item.key ? "default" : "outline"}
            onClick={() => setTab(item.key)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      {tab === "chat" ? (
        <div className="mt-2 flex flex-col gap-2">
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
      ) : null}
    </div>
  );

  return (
    <AdminTreeNavLayout nav={nav}>
      {tab === "chat" ? (
        <PiChatTab
          sessions={sessions}
          currentId={currentId}
          onSelect={setCurrentId}
          onRefreshSessions={() => void loadSessions()}
        />
      ) : null}
      {tab === "memory" ? <PiMemoryTab /> : null}
      {tab === "notes" ? <PiNotesTab /> : null}
      {tab === "tasks" ? <PiTaskTab /> : null}
      {tab === "rules" ? <PiRuleTab /> : null}
      {tab === "audit" ? <PiAuditTab /> : null}
      {tab === "pending" ? <PiPendingActionsTab /> : null}
      {tab === "providers" ? <PiProviderTab /> : null}
      {tab === "usage" ? <PiUsageTab /> : null}
    </AdminTreeNavLayout>
  );
}
