/**
 * Pi 助手 · 对话子页（ADR-0078）：原 PiApp 的 9 tab 单页拆为 9 个独立权限页后，
 * 对话页自持会话列表状态（sessions / currentId / loadSessions），包 PiChatTab。
 *
 * 其余 8 个子页各自独立、0 props（PiMemoryTab / PiNotesTab / PiTaskTab /
 * PiRuleTab / PiAuditTab / PiPendingActionsTab / PiProviderTab / PiUsageTab），
 * 不经过本组件——会话列表只有对话页需要，其余功能数据全自持。
 */

import {useCallback, useEffect, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {PiBoard, PiSessionAdmin} from "@/shared/Pi";
import {PiChatTab} from "./PiChatTab";

/** URL 一律走 ADMIN_URLS（内含 adminPath 前缀），本组件不接收 props；fallback 由 astro-island 的 slot 承担。 */
export default function PiChatApp() {
  const {t} = useTranslation();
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

  return (
    <PiChatTab
      sessions={sessions}
      currentId={currentId}
      onSelect={setCurrentId}
      onRefreshSessions={() => void loadSessions()}
    />
  );
}
