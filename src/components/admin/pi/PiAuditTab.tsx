/**
 * Pi 助手 · 审计日志 tab（ADR-0077 T05）：自动写流水 + 按 flag/source 筛选 + 单条回滚。
 *
 * 回滚是二次确认的破坏性操作：目标行在写入后被人改过时后端返回 409
 * `actionRollbackFailed`，前端只提示、不重试（重试也一定失败）。
 * 翻页用 keyset（`written_at, id`），不用 offset —— 新写入会让 offset 错位。
 */

import {useCallback, useEffect, useState} from "react";

import {ScrollText} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Badge, type BadgeTone} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {PageHeader} from "@/components/ui/page-header";
import {ADMIN_URLS} from "@/shared/StringUtils";
import {PI_ACTION_FLAGS, PI_ACTION_SOURCES, type PiActionFlag, type PiActionLog, type PiActionSource} from "@/shared/Pi";
import {formatPiTime, readErrorMessage} from "./piFormat";

interface AuditResponse {
  entries: PiActionLog[];
}

const PAGE_SIZE = 50;

const FLAG_LABELS: Record<PiActionFlag, string> = {
  normal: "pi.audit.flagNormal",
  supersede: "pi.audit.flagSupersede",
  delete: "pi.audit.flagDelete",
  cross_project: "pi.audit.flagCrossProject",
  rollback: "pi.audit.flagRollback",
};

const SOURCE_LABELS: Record<PiActionSource, string> = {
  agent: "pi.audit.sourceAgent",
  user: "pi.audit.sourceUser",
  cron: "pi.audit.sourceCron",
  rule: "pi.audit.sourceRule",
};

const FLAG_TONE: Record<PiActionFlag, BadgeTone> = {
  normal: "neutral",
  supersede: "warning",
  delete: "danger",
  cross_project: "warning",
  rollback: "accent",
};

function buildQuery(flag: string, source: string, cursor?: PiActionLog): string {
  const params = new URLSearchParams({limit: String(PAGE_SIZE)});
  if (flag) params.set("flag", flag);
  if (source) params.set("source", source);
  if (cursor) {
    params.set("cursorWrittenAt", cursor.writtenAt);
    params.set("cursorId", cursor.id);
  }
  return `${ADMIN_URLS.ajaxPiAudit()}?${params.toString()}`;
}

export function PiAuditTab() {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiActionLog[]>([]);
  const [flag, setFlag] = useState("");
  const [source, setSource] = useState("");
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);

  const fetchPage = useCallback(async (cursor?: PiActionLog) => {
    setLoading(true);
    try {
      const res = await fetch(buildQuery(flag, source, cursor), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const board = (await res.json()) as AuditResponse;
      const page = board.entries ?? [];
      setEntries((prev) => (cursor ? [...prev, ...page] : page));
      setHasMore(page.length === PAGE_SIZE);
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setLoading(false);
    }
  }, [flag, source, t]);

  useEffect(() => {
    void fetchPage();
  }, [fetchPage]);

  const rollback = useCallback(async (entry: PiActionLog) => {
    if (!window.confirm(t("pi.audit.rollbackConfirm"))) return;
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiAuditRollback(entry.id), {method: "POST"});
      if (!res.ok) {
        // 409 = 目标行已被改过或被并发回滚；重试一定失败，只提示不重试。
        showToast(await readErrorMessage(res, t("common.networkError")), "error");
        return;
      }
      void fetchPage();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [fetchPage, t]);

  return (
    <div className="flex w-full flex-col gap-5 px-4 py-8 md:px-8">
      {/* 布局偏离记录：原复刻 talorys §89 居中窄栏 mx-auto max-w-3xl，已按用户要求改 w-full 铺满详情页（同 memory 页）。 */}
      <PageHeader
        title={t("pi.audit.title")}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={flag}
              onChange={(event) => setFlag(event.target.value)}
              className="h-9 rounded-[10px] border border-input bg-background px-3 text-sm"
              aria-label={t("pi.audit.flag")}
            >
              <option value="">{t("pi.audit.allFlags")}</option>
              {PI_ACTION_FLAGS.map((value) => (
                <option key={value} value={value}>{t(FLAG_LABELS[value])}</option>
              ))}
            </select>
            <select
              value={source}
              onChange={(event) => setSource(event.target.value)}
              className="h-9 rounded-[10px] border border-input bg-background px-3 text-sm"
              aria-label={t("pi.audit.source")}
            >
              <option value="">{t("pi.audit.allSources")}</option>
              {PI_ACTION_SOURCES.map((value) => (
                <option key={value} value={value}>{t(SOURCE_LABELS[value])}</option>
              ))}
            </select>
          </div>
        }
      />

      {entries.length === 0 ? (
        <EmptyState icon={<ScrollText />} title={t("pi.audit.empty")} />
      ) : (
        <section className="divide-y divide-border overflow-hidden rounded-[14px] border bg-card shadow-xs">
          {entries.map((entry) => (
            <div key={entry.id} className="p-4 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={FLAG_TONE[entry.flag]}>{t(FLAG_LABELS[entry.flag])}</Badge>
                <span className="font-mono font-medium">{entry.tool}</span>
                <span className="text-muted-foreground">
                  {entry.targetTable}/{entry.targetId}
                </span>
                <Badge>{t(SOURCE_LABELS[entry.source])}</Badge>
                <span className="ml-auto text-muted-foreground">{formatPiTime(entry.writtenAt)}</span>
              </div>
              <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2">
                <div className="rounded-lg bg-muted/50 p-2">
                  <p className="mb-1 text-[10px] uppercase text-muted-foreground">{t("pi.audit.before")}</p>
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all">{entry.beforeJson ?? "—"}</pre>
                </div>
                <div className="rounded-lg bg-muted/50 p-2">
                  <p className="mb-1 text-[10px] uppercase text-muted-foreground">{t("pi.audit.after")}</p>
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all">{entry.afterJson ?? "—"}</pre>
                </div>
              </div>
              <div className="mt-2">
                {entry.rolledBackAt ? (
                  <span className="text-muted-foreground">
                    {t("pi.audit.rolledBack")} · {formatPiTime(entry.rolledBackAt)}
                  </span>
                ) : (
                  <Button type="button" variant="ghost" size="sm" onClick={() => void rollback(entry)}>
                    {t("pi.audit.rollback")}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </section>
      )}

      {hasMore ? (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={loading}
            onClick={() => void fetchPage(entries[entries.length - 1])}
          >
            {t("pi.audit.more")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
