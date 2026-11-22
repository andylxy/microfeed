/**
 * 单规则的执行历史（分页弹窗）。
 *
 * 与「最近执行」全局流水（PiRuleTab 底部）的区别：这里只看一条规则，且能翻页
 * 看更早的记录、展开看完整输出与耗时。分页走 `before=<started_at>,<id>` 复合游标
 * —— `started_at` 是毫秒转秒的固定格式，同一 tick 批量开跑时可能完全相同，
 * 单列游标会漏行（方案 D12）。
 */

import {useCallback, useEffect, useState} from "react";

import {ChevronDown, History} from "lucide-react";

import {formatAdminDbDateTime} from "@/client/admin-date-format";
import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {PiRule, PiRuleRun} from "@/shared/Pi";
import {RUN_LABELS, RUN_TONE} from "./ruleRunDisplay";

interface RunsPage {
  entries: PiRuleRun[];
  hasMore: boolean;
}

/** 耗时：两端都是 `YYYY-MM-DD HH:MM:SS`（UTC），秒差即耗时。 */
function durationText(startedAt: string, finishedAt: string | null): string | null {
  if (!finishedAt) return null;
  const start = Date.parse(`${startedAt.replace(" ", "T")}Z`);
  const end = Date.parse(`${finishedAt.replace(" ", "T")}Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export default function PiRuleHistoryDialog({
  open,
  onOpenChange,
  rule,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rule: PiRule | null;
}) {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiRuleRun[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState("");

  const load = useCallback(async (before?: string) => {
    if (!rule) return;
    setLoading(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiRuleRuns(rule.id, before), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const page = await res.json() as RunsPage;
      setEntries((current) => (before ? [...current, ...page.entries] : page.entries));
      setHasMore(page.hasMore);
    } catch {
      // 分页失败只停住「加载更多」，同时告知一次：静默失败会让用户以为这条规则只有一页。
      setHasMore(false);
      showToast(t("common.networkError"), "error");
    } finally {
      setLoading(false);
    }
  }, [rule, t]);

  // 每次打开都从头取：弹窗关着时的执行不会自己刷新，重开必须是新数据。
  useEffect(() => {
    if (!open) return;
    setEntries([]);
    setExpanded("");
    void load();
  }, [open, load]);

  const last = entries[entries.length - 1];
  const loadMore = () => {
    if (!last) return;
    void load(`${last.startedAt},${last.id}`);
  };

  return (
    <AdminDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`${t("pi.rules.history")}${rule ? ` · ${rule.name}` : ""}`}
    >
      <div className="grid gap-2 p-4">
        {entries.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {loading ? t("pi.rules.loading") : t("pi.rules.historyEmpty")}
          </p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-[14px] border">
            {entries.map((run) => {
              const duration = durationText(run.startedAt, run.finishedAt);
              const isOpen = expanded === run.id;
              return (
                <li key={run.id}>
                  <button
                    type="button"
                    onClick={() => setExpanded(isOpen ? "" : run.id)}
                    className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted/40"
                  >
                    <Badge tone={RUN_TONE[run.status]}>{t(RUN_LABELS[run.status])}</Badge>
                    <span className="font-mono">{formatAdminDbDateTime(run.startedAt)}</span>
                    {duration ? <span className="text-muted-foreground">{duration}</span> : null}
                    <ChevronDown className={`ml-auto size-3.5 text-muted-foreground transition-transform ${isOpen ? "rotate-180" : ""}`} />
                  </button>
                  {isOpen ? (
                    <div className="grid gap-1 border-t bg-muted/20 px-3 py-2 text-xs">
                      {run.error ? (
                        <p className="whitespace-pre-wrap break-words text-destructive">{run.error}</p>
                      ) : null}
                      {run.result ? (
                        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5">
                          {run.result}
                        </pre>
                      ) : null}
                      {!run.error && !run.result ? (
                        <p className="text-muted-foreground">{t("pi.rules.runNoOutput")}</p>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {hasMore ? (
          <Button type="button" variant="outline" size="sm" disabled={loading} onClick={loadMore}>
            <History /> {loading ? t("pi.rules.loading") : t("pi.rules.loadMore")}
          </Button>
        ) : null}
      </div>
    </AdminDialog>
  );
}
