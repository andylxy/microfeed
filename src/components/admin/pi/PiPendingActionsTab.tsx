/**
 * Pi 助手 · 规则待确认 tab（ADR-0077 T05 / ADR-0089 泛化）。
 *
 * `pi_pending_action` 现在承载两种工具，confirm 按各自后端路由走：
 * - `proposeRuleChange`：规则变更会影响后续所有定时行为，agent 不能直接落库，人工在这里确认。
 *   确认时后端要求「规则当前行 = 提议者看到的那一版」（含 `updated_at`），提议之后规则被改过
 *   就返回 409 `pendingActionVersion`；前端只提示、不自动重试。
 * - `proposeTaskComplete`（ADR-0089）：执行器干完活提议把目标任务标 done，人确认才真正落库；
 *   确认时后端比对「任务当前状态 = 提议者看到的那一版」防串味。
 */

import {useCallback, useEffect, useState} from "react";

import {ClipboardCheck} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {PageHeader} from "@/components/ui/page-header";
import {ADMIN_URLS} from "@/shared/StringUtils";
import {PI_TASK_COMPLETE_TOOL, type PiPendingAction, type PiRuleProposal, type PiTaskCompleteProposal} from "@/shared/Pi";
import {formatPiTime, readErrorMessage} from "./piFormat";

interface ActionsResponse {
  entries: PiPendingAction[];
}

/**
 * payload 是待确认提议的 JSON；解析失败只影响预览文案，不影响按钮可用性。
 * 按 tool 分流：规则变更显示「op: name · spec」，任务完成显示人可读的「提议标记完成」文案。
 */
function parsePreview(action: PiPendingAction, t: (key: string) => string): string {
  if (action.preview) return action.preview;
  try {
    if (action.tool === PI_TASK_COMPLETE_TOOL) {
      const proposal = JSON.parse(action.payload) as PiTaskCompleteProposal;
      // 后端已把 targetId 写进 pi_pending_action.target_id，这里只补判据语义。
      return `${t("pi.actions.taskCompletePreview")} · ${proposal.expected.status}`;
    }
    const proposal = JSON.parse(action.payload) as PiRuleProposal;
    const fields = proposal.fields;
    if (!fields) return proposal.op;
    return `${proposal.op}: ${fields.name} · ${fields.scheduleSpec}`;
  } catch {
    return action.payload;
  }
}

export function PiPendingActionsTab() {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiPendingAction[]>([]);
  const [busyId, setBusyId] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiActions(), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEntries((await res.json() as ActionsResponse).entries ?? []);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const confirm = useCallback(async (id: string) => {
    setBusyId(id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiActionConfirm(id), {method: "POST"});
      if (!res.ok) {
        // 409 有三种：版本不符 / 已过期 / 同目标已有未决。文案由后端给出，不在这里猜。
        showToast(await readErrorMessage(res, t("common.networkError")), "error");
        void load();
        return;
      }
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId("");
    }
  }, [load, t]);

  const cancel = useCallback(async (id: string) => {
    setBusyId(id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiActionCancel(id), {method: "POST"});
      if (!res.ok) {
        showToast(await readErrorMessage(res, t("common.networkError")), "error");
        void load();
        return;
      }
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId("");
    }
  }, [load, t]);

  return (
    <div className="flex w-full flex-col gap-5 px-4 py-8 md:px-8">
      {/* 布局偏离记录：原复刻 talorys §89 居中窄栏 mx-auto max-w-3xl，已按用户要求改 w-full 铺满详情页（同 memory 页）。 */}
      <PageHeader
        title={t("pi.actions.title")}
        description={t("pi.actions.confirmHint")}
      />
      {entries.length === 0 ? (
        <EmptyState icon={<ClipboardCheck />} title={t("pi.actions.empty")} />
      ) : (
        <section className="flex flex-col gap-3">
          {entries.map((entry) => (
            <div key={entry.id} className="rounded-[14px] border bg-card p-4 shadow-xs">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge tone="accent"><span className="font-mono">{entry.tool}</span></Badge>
                <span className="text-muted-foreground">
                  {t("pi.actions.targetVersion")} {entry.targetVersion}
                </span>
                <span className="ml-auto text-muted-foreground">
                  {t("pi.actions.expiresAt")}: {formatPiTime(entry.expiresAt)}
                </span>
              </div>
              <div className="mt-3 rounded-lg bg-muted/60 px-3 py-2">
                <p className="text-sm font-medium">{parsePreview(entry, t)}</p>
                {entry.preview ? (
                  <p className="mt-1 font-mono text-xs text-muted-foreground">{entry.preview}</p>
                ) : null}
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busyId === entry.id}
                  onClick={() => void cancel(entry.id)}
                >
                  {t("pi.actions.cancel")}
                </Button>
                <Button
                  type="button"
                  disabled={busyId === entry.id}
                  onClick={() => void confirm(entry.id)}
                >
                  {t("pi.actions.confirm")}
                </Button>
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
