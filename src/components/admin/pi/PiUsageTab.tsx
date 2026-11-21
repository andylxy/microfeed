/**
 * Pi 助手 · 用量 tab（ADR-0077 T05）：今日 + 近 7 天 `pi_usage_daily`。
 *
 * 两个口径必须说清：① 日界是 UTC（免费额度 00:00 UTC 重置 = 北京 08:00），
 * 不是本地日；② 只有请求数与 token，不含金额——不是账单或余额。
 * 近 7 天一条记录都没有时后端返回 404 `usageMissing`，这里按空态展示，不弹错误。
 */

import {useCallback, useEffect, useState} from "react";

import {Activity} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {EmptyState} from "@/components/ui/empty-state";
import {PageHeader} from "@/components/ui/page-header";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {PiUsageDay} from "@/shared/Pi";
import {readErrorMessage} from "./piFormat";

interface UsageResponse {
  today: PiUsageDay;
  days: PiUsageDay[];
}

export function PiUsageTab() {
  const {t} = useTranslation();
  const [usage, setUsage] = useState<UsageResponse | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiUsage(), {cache: "no-store"});
      if (res.status === 404) {
        setUsage(null);
        return;
      }
      if (!res.ok) {
        showToast(await readErrorMessage(res, t("common.networkError")), "error");
        return;
      }
      setUsage(await res.json() as UsageResponse);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const today = usage?.today;
  const rows: {key: string; label: string; value: number | undefined}[] = [
    {key: "requests", label: t("pi.usage.requests"), value: today?.aiRequests},
    {key: "input", label: t("pi.usage.inputTokens"), value: today?.inputTokens},
    {key: "output", label: t("pi.usage.outputTokens"), value: today?.outputTokens},
    {key: "tools", label: t("pi.usage.toolCalls"), value: today?.toolCalls},
    {key: "errors", label: t("pi.usage.errors"), value: today?.aiErrors},
  ];

  return (
    <div className="flex w-full flex-col gap-5 px-4 py-8 md:px-8">
      {/* 布局偏离记录：原复刻 talorys §89 居中窄栏 mx-auto max-w-3xl，已按用户要求改 w-full 铺满详情页（同 memory 页）。 */}
      <PageHeader title={t("pi.usage.title")} description={t("pi.usage.note")} />

      {!usage ? (
        <EmptyState
          icon={<Activity />}
          title={t("pi.usage.title")}
          description={t("pi.usage.empty")}
        />
      ) : (
        <>
          <section className="rounded-[14px] border bg-card p-5 text-card-foreground shadow-xs">
            <h3 className="text-sm font-medium text-muted-foreground">{t("pi.usage.today")}</h3>
            <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-5">
              {rows.map((row) => (
                <div key={row.key} className="rounded-lg border bg-background p-4">
                  <p className="text-xs text-muted-foreground">{row.label}</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">{row.value ?? 0}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-[14px] border bg-card p-5 text-card-foreground shadow-xs">
            <h3 className="text-sm font-medium text-muted-foreground">{t("pi.usage.last7")}</h3>
            <div className="mt-3 divide-y divide-border overflow-hidden rounded-lg border bg-background text-xs">
              {(usage.days ?? []).length === 0 ? (
                <p className="p-4 text-center text-muted-foreground">{t("pi.usage.empty")}</p>
              ) : (
                usage.days.map((day) => (
                  <div
                    key={day.day}
                    className="grid grid-cols-2 gap-2 px-4 py-3 md:grid-cols-6"
                  >
                    <span className="font-mono font-medium">{day.day}</span>
                    <span>{t("pi.usage.requests")}: <b className="tabular-nums">{day.aiRequests}</b></span>
                    <span>{t("pi.usage.inputTokens")}: <b className="tabular-nums">{day.inputTokens}</b></span>
                    <span>{t("pi.usage.outputTokens")}: <b className="tabular-nums">{day.outputTokens}</b></span>
                    <span>{t("pi.usage.toolCalls")}: <b className="tabular-nums">{day.toolCalls}</b></span>
                    <span>{t("pi.usage.errors")}: <b className="tabular-nums">{day.aiErrors}</b></span>
                  </div>
                ))
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
