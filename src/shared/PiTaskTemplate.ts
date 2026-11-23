/**
 * 执行器「按模板建任务」的纯助手（ADR-0089 / ADR-0091）。
 *
 * 为什么落 shared：建任务的幂等键、标题占位替换、截止时间换算三件事，
 * cron 执行器和测试都要用，且只依赖 `src/shared/DateTime.ts` 与类型，
 * 不 import server，满足 shared 中立性。
 *
 * 这里没有任何「完成判据」逻辑——执行器的收口规则只有一条：本轮跑成功即标完成，
 * 见 `src/server/pi/scheduling.ts` 的 `fireRule` 与 ADR-0091。
 */

import {toDayKey, toIso} from "@/shared/DateTime";
import type {PiTaskTemplatePeriod} from "@/shared/Pi";

const MS_PER_DAY = 86_400_000;

/**
 * 算幂等键的周期段（ADR-0090 D3）。同一规则同一周期必须算出同一个键，
 * 否则 DB 唯一索引挡不住重复建任务。
 */
export function computePeriodKey(period: PiTaskTemplatePeriod, now: Date): string {
  if (period === "once") return "once";
  if (period === "daily") return toDayKey(now);
  if (period === "monthly") return toDayKey(now).slice(0, 7);
  return isoWeekKey(now);
}

/**
 * 规则按模板建任务的幂等键：`<ruleId>:<periodKey>`（存 `pi_task.ext3`）。
 * 唯一索引 `pi_task_idempotency` 保证同一规则同一周期只会有一条任务。
 */
export function computeIdempotencyKey(
  ruleId: string,
  period: PiTaskTemplatePeriod,
  now: Date,
): string {
  return `${ruleId}:${computePeriodKey(period, now)}`;
}

/** ISO-8601 周键 `YYYY-Www`（跨年周归属按「周四所在年」判定，不按 12-31 硬切）。 */
function isoWeekKey(date: Date): string {
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  // getUTCDay：周日 = 0 → 当作 7，ISO 周里周一 = 1。
  const weekday = thursday.getUTCDay() || 7;
  thursday.setUTCDate(thursday.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((thursday.getTime() - yearStart.getTime()) / MS_PER_DAY + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/**
 * 模板 `dueInDays` → 任务截止时间（`T19`，当天 0 点 UTC）。
 * 0 = 今天 0 点，7 = 七天后 0 点；未声明则无截止时间。
 */
export function computeTemplateDueAt(dueInDays: number | undefined, now: Date): string | null {
  if (dueInDays === undefined) return null;
  const todayStartUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return toIso(new Date(todayStartUtc + dueInDays * MS_PER_DAY));
}

/** 模板标题占位替换：`{{date}}` → 建任务当天 `YYYY-MM-DD`（UTC）。 */
export function renderTemplateTitle(title: string, now: Date): string {
  return title.split("{{date}}").join(toDayKey(now));
}
