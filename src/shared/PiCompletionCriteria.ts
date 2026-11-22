/**
 * 执行器完成判据的确定性评估器（ADR-0090）。
 *
 * 为什么落 shared：**同一套「什么叫干完了」不能有两份实现**。
 * 执行器在 cron 里靠它决定能不能自动标 done，规则表单要让人预览「这条判据现在满不满足」。
 * 两处各写一遍必然漂移（判据成立而界面说不成立 = 最坏那种 bug），故唯一实现放 shared，
 * 只依赖 `src/shared/DateTime.ts` 与类型，不 import server，满足 shared 中立性。
 *
 * 三条判据全是纯函数、无模型参与：`manual` 恒不成立（走 HITL）、`duePassed` 比时间戳、
 * `checklistComplete` 数 Markdown 复选框。**没有任何一条让 AI 自评**——这是 ADR-0089 D3
 * 与 ADR-0090 D1 的底线，假闭环比不自动化更糟。
 */

import {toDayKey, toEpochMs, toIso} from "@/shared/DateTime";
import type {PiCompletionCriteria, PiTaskTemplatePeriod} from "@/shared/Pi";

/** 判据评估结果：`satisfied` 决定能否自动标 done，`reason` 进 `run.result` 可追溯。 */
export interface PiCriteriaEvaluation {
  satisfied: boolean;
  /** 机器可读的原因码（会写进执行记录，事后能追「为什么自动完成 / 为什么没有」）。 */
  reason: string;
}

/**
 * 判据评估只需要任务的两个字段。用最小形状收口：前端预览拿不到完整任务行时也能调用，
 * 且不会因为 `PiTask` 加字段就改动这个签名。
 */
export interface PiCriteriaTaskView {
  description: string;
  dueAt: string | null;
}

const MS_PER_DAY = 86_400_000;

/**
 * 评估判据是否成立（ADR-0090 D1）。
 *
 * - `manual`（含 `null`，历史规则未配判据）→ 恒不成立，永远走 HITL 人确认。
 * - `duePassed` → `due_at` 为空则不成立（没有截止时间没有「到期」概念）；否则当前时刻 >= 截止时刻。
 * - `checklistComplete` → `description` 中**至少一个** Markdown 复选框且**全部已勾**才成立；
 *   一个复选框都没有时不成立（fail-closed：空描述不能被当成「清单已完成」）。
 */
export function evaluateCompletionCriteria(
  criteria: PiCompletionCriteria | null,
  task: PiCriteriaTaskView,
  now: Date,
): PiCriteriaEvaluation {
  if (criteria === null || criteria.type === "manual") {
    return {satisfied: false, reason: "manual"};
  }

  if (criteria.type === "duePassed") {
    const dueMs = toEpochMs(task.dueAt);
    if (dueMs === null) return {satisfied: false, reason: "duePassed:no-due"};
    return now.getTime() >= dueMs
      ? {satisfied: true, reason: "duePassed:reached"}
      : {satisfied: false, reason: "duePassed:pending"};
  }

  // checklistComplete：正则每次新建，避免共享 g 正则的 lastIndex 状态。
  const boxes = Array.from(task.description.matchAll(/^[ \t]*[-*][ \t]+\[([ xX])\]/gmu));
  if (boxes.length === 0) return {satisfied: false, reason: "checklist:no-items"};
  const open = boxes.filter((match) => (match[1] ?? " ") === " ").length;
  return open === 0
    ? {satisfied: true, reason: `checklist:all-done(${boxes.length})`}
    : {satisfied: false, reason: `checklist:open(${open}/${boxes.length})`};
}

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
