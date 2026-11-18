/**
 * Pi 助手后台界面（ADR-0077）。T06 后为 9 个 tab：对话 / 记忆 / 笔记 / 任务 /
 * 提醒 / 审计日志 / 规则待确认 / AI 提供商 / 用量。
 *
 * 数据各自在子 tab 内取：会话列表在这里持有（左侧 nav 用它），
 * 记忆、笔记、任务、提醒、审计、待确认、提供商、用量完全自持，互不干扰。
 */

import {useCallback, useEffect, useState} from "react";

import {
  Activity,
  Bot,
  Brain,
  CalendarClock,
  ClipboardCheck,
  MessageSquare,
  NotebookPen,
  ScrollText,
  Server,
  type LucideIcon,
} from "lucide-react";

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

/** URL 一律走 ADMIN_URLS（内含 adminPath 前缀），本组件不接收 props；fallback 由 astro-island 的 slot 承担。 */
export default function PiApp() {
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

  const tabs: {key: PiTab; label: string; icon: LucideIcon}[] = [
    {key: "chat", label: t("pi.ui.tabChat"), icon: MessageSquare},
    {key: "memory", label: t("pi.ui.tabMemory"), icon: Brain},
    {key: "notes", label: t("pi.ui.tabNotes"), icon: NotebookPen},
    {key: "tasks", label: t("pi.ui.tabTasks"), icon: CalendarClock},
    {key: "rules", label: t("pi.ui.tabRules"), icon: Bot},
    {key: "audit", label: t("pi.ui.tabAudit"), icon: ScrollText},
    {key: "pending", label: t("pi.ui.tabPending"), icon: ClipboardCheck},
    {key: "providers", label: t("pi.ui.tabProviders"), icon: Server},
    {key: "usage", label: t("pi.ui.tabUsage"), icon: Activity},
  ];

  /** 左栏只放 9 个 tab；会话列表由 PiChatTab 自己持有，避免两份同屏。 */
  const nav = (
    <div className="flex flex-col gap-1">
      {tabs.map(({key, label, icon: Icon}) => (
        <Button
          key={key}
          type="button"
          variant={tab === key ? "default" : "ghost"}
          className="justify-start gap-2.5"
          onClick={() => setTab(key)}
        >
          <Icon className="size-4 shrink-0" />
          {label}
        </Button>
      ))}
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
