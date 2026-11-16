/**
 * Pi 助手 · 用量 tab（ADR-0077 T05）：今日 + 近 7 天 `pi_usage_daily`。
 *
 * 两个口径必须说清：① 日界是 UTC（免费额度 00:00 UTC 重置 = 北京 08:00），
 * 不是本地日；② 只有请求数与 token，不含金额——不是账单或余额。
 * 近 7 天一条记录都没有时后端返回 404 `usageMissing`，这里按空态展示，不弹错误。
 */

import {useCallback, useEffect, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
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
    <div className="flex flex-col gap-4">
      <section className="rounded-[14px] border bg-card p-5 text-card-foreground shadow-xs">
        <h2 className="text-lg font-semibold">{t("pi.usage.today")}</h2>
        {today ? null : (
          <p className="mt-1 text-xs text-muted-foreground">{t("pi.usage.empty")}</p>
        )}
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {rows.map((row) => (
            <div key={row.key} className="rounded-md border bg-background p-3">
              <p className="text-xs text-muted-foreground">{row.label}</p>
              <p className="text-xl font-semibold">{row.value ?? 0}</p>
            </div>
          ))}
        </div>
        <p className="mt-5 text-xs text-muted-foreground">{t("pi.usage.note")}</p>
      </section>

      <section className="rounded-[14px] border bg-card p-5 text-card-foreground shadow-xs">
        <h2 className="text-lg font-semibold">{t("pi.usage.last7")}</h2>
        <div className="mt-4 flex flex-col gap-1">
          {(usage?.days ?? []).map((day) => (
            <div key={day.day} className="grid grid-cols-2 gap-2 rounded-md border bg-background p-2 text-xs md:grid-cols-6">
              <span className="font-mono">{day.day}</span>
              <span>{t("pi.usage.requests")}: {day.aiRequests}</span>
              <span>{t("pi.usage.inputTokens")}: {day.inputTokens}</span>
              <span>{t("pi.usage.outputTokens")}: {day.outputTokens}</span>
              <span>{t("pi.usage.toolCalls")}: {day.toolCalls}</span>
              <span>{t("pi.usage.errors")}: {day.aiErrors}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
