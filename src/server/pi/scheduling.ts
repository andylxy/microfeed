/**
 * Pi 助手（ADR-0077）提醒调度层：解析 schedule_spec、算下一次触发、执行到期规则。
 *
 * 触发通道复用项目既有的**每小时 cron**（`maintenance.ts` scheduled 分支），
 * 不新增 DO alarm：最坏延迟 = 3599 秒（1 小时 - 1 秒）。
 *
 * `schedule_spec` 语法（本项目自定义，紧凑且可读）：
 * - `every:<minutes>`      每 N 分钟（1..1440）
 * - `daily:<HH>:<MM>`      每天某时刻（本地时区）
 * - `weekly:<0-6>:<HH>:<MM>` 每周某天（0=周日）
 * - `monthly:<1-31>:<HH>:<MM>` 每月某日（小月顺延，逐日遍历）
 * - `once:<ISO-8601>`      一次性（时间已过则返回 null）
 *
 * 时区只支持 `UTC` 与 `Asia/Shanghai`（0 次/年 DST，无需夏令时分支）；
 * 其他值时区解析失败 → `computeNextRun` 返回 null → 规则置 enabled=0 并写
 * status='failed' 的执行记录（不静默，方案 §17-D2）。
 *
 * 日历遍历硬上限 400 天：超限仍无合法时刻返回 null（防非法 spec 造成死循环）。
 */

import type {PiDb, PiRule} from "./types";
import {PI_RULE_MAX_DAYS} from "@/shared/Pi";
import {
  advanceRuleStatement,
  disableRule,
  disableRuleStatement,
  dueRules,
  finishRunStatement,
  reclaimStaleRunningRuns,
  skipRule,
  startRun,
  toIso,
} from "./store";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** 错过的容忍窗口：≤24h 补跑 1 次，>24h 跳过（推下一次，不补历史）。 */
const MISSED_RUN_TOLERANCE_MS = DAY_MS;

export type PiSchedule =
  | {kind: "every"; minutes: number}
  | {kind: "daily"; hour: number; minute: number}
  | {kind: "weekly"; weekday: number; hour: number; minute: number}
  | {kind: "monthly"; dayOfMonth: number; hour: number; minute: number}
  | {kind: "once"; at: string};

/** 解析 spec；非法返回 null（调用方据此写 failed run，不抛错中断整批扫描）。 */
export function parseSchedule(spec: string): PiSchedule | null {
  const text = spec.trim();
  const [head, ...rest] = text.split(":");
  const parts = rest.join(":");
  if (head === "every") {
    const minutes = Number(parts);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return null;
    return {kind: "every", minutes};
  }
  if (head === "daily") {
    // 解构默认值把 `undefined` 归到 -1：缺段直接判非法，不让 `Number(undefined)` 静默变 NaN。
    const [h = -1, m = -1] = parts.split(":").map(Number);
    if (!isValidTime(h, m)) return null;
    return {kind: "daily", hour: h, minute: m};
  }
  if (head === "weekly") {
    const [d = -1, h = -1, m = -1] = parts.split(":").map(Number);
    if (!Number.isInteger(d) || d < 0 || d > 6 || !isValidTime(h, m)) return null;
    return {kind: "weekly", weekday: d, hour: h, minute: m};
  }
  if (head === "monthly") {
    const [d = -1, h = -1, m = -1] = parts.split(":").map(Number);
    if (!Number.isInteger(d) || d < 1 || d > 31 || !isValidTime(h, m)) return null;
    return {kind: "monthly", dayOfMonth: d, hour: h, minute: m};
  }
  if (head === "once") {
    const at = parts;
    if (at === "" || Number.isNaN(Date.parse(at))) return null;
    return {kind: "once", at};
  }
  return null;
}

function isValidTime(hour: number, minute: number): boolean {
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 &&
    Number.isInteger(minute) && minute >= 0 && minute <= 59;
}

/** 时区 → UTC 偏移分钟；不认识返回 null（只支持两个确定值，避免猜时区库）。 */
function tzOffsetMinutes(timezone: string): number | null {
  if (timezone === "UTC") return 0;
  if (timezone === "Asia/Shanghai") return 480;
  return null;
}

/**
 * 下一次触发时刻；无法在 400 天内找到合法时刻返回 null。
 *
 * 逐日遍历实现统一覆盖 daily/weekly/monthly（含「31 日在小月不存在」的顺延），
 * `every` 直接按毫秒推进不参与遍历。
 */
export function computeNextRun(
  spec: string,
  timezone: string,
  after: Date,
): Date | null {
  const schedule = parseSchedule(spec);
  if (!schedule) return null;
  if (schedule.kind === "once") {
    const at = Date.parse(schedule.at);
    return at > after.getTime() ? new Date(at) : null;
  }
  if (schedule.kind === "every") {
    return new Date(after.getTime() + schedule.minutes * MINUTE_MS);
  }
  const offset = tzOffsetMinutes(timezone);
  if (offset === null) return null;

  const localNow = after.getTime() + offset * MINUTE_MS;
  const localMidnight = localNow - (localNow % DAY_MS);
  for (let dayOffset = 0; dayOffset <= PI_RULE_MAX_DAYS; dayOffset += 1) {
    const midnight = localMidnight + dayOffset * DAY_MS;
    const candidateLocal = midnight + schedule.hour * 60 * MINUTE_MS + schedule.minute * MINUTE_MS;
    const localDate = new Date(candidateLocal);
    if (schedule.kind === "weekly" && localDate.getUTCDay() !== schedule.weekday) continue;
    if (schedule.kind === "monthly" && localDate.getUTCDate() !== schedule.dayOfMonth) continue;
    if (candidateLocal > localNow) return new Date(candidateLocal - offset * MINUTE_MS);
  }
  return null;
}

/** agent_prompt 规则的 AI 调用入口：规则按 owner 执行；provider 是全站共享配置（ADR-0079）。 */
export type PiAgentPromptRunner = (rule: PiRule, ownerUserId: string) => Promise<string>;

export interface PiFireResult {
  ruleId: string;
  status: "ok" | "failed";
  nextRunAt: string | null;
  error?: string;
}

/**
 * 执行一条规则：写执行记录 → 推进游标。
 *
 * - `reminder` / `digest`：把 message 写入 `pi_rule_run.result`（推送渠道二期不做，
 *   当前语义是「到点生成待看条目」，台账可查）。
 * - `agent_prompt`：调一次注入的 runner（只读聚合，不写业务表）；未注入 runner 时
 *   记 failed — 这是 T04 的显式未接线状态，T06 接上 providers 后自然可用。
 */
export async function fireRule(
  db: PiDb,
  rule: PiRule,
  ownerUserId: string,
  now: Date,
  runId: string,
  runner?: PiAgentPromptRunner,
): Promise<PiFireResult> {
  const nextRun = computeNextRun(rule.scheduleSpec, rule.timezone, now);
  const nextRunIso = nextRun ? toIso(nextRun) : null;
  const nowIsoText = toIso(now);

  // H1 孤儿回收：本次要开新跑 = 上一轮已死（cron 每小时一轮、同规则顺序执行不并发）。
  // 先把该规则崩溃残留的 `running` 行判 failed，否则它会永久挂着（pruneRuleRuns 按
  // OFFSET 留 500，不按 status 回收）。放在 startRun 之前，三条分支都覆盖。
  await reclaimStaleRunningRuns(db, rule.id);

  if (nextRun === null) {
    // 超 400 天无合法时刻 / spec 非法 → 关规则并留 failed 记录（不静默）。
    await startRun(db, runId, rule.id);
    // 终结执行记录 + 关规则原子提交：避免「记了 failed 但规则还开着」的下小时重扫。
    await db.batch([
      finishRunStatement(db, runId, "failed", null, "no valid schedule within 400 days"),
      disableRuleStatement(db, rule.id),
    ]);
    return {ruleId: rule.id, status: "failed", nextRunAt: null, error: "no valid schedule within 400 days"};
  }

  await startRun(db, runId, rule.id);
  try {
    let result: string;
    if (rule.kind === "agent_prompt") {
      if (!runner) {
        throw new Error("agent prompt runner not wired by the caller");
      }
      result = await runner(rule, ownerUserId);
    } else {
      result = rule.message;
    }
    // 终结执行记录 + 推进游标必须原子：否则「记了 ok 但游标没推」会让下一小时
    // cron 把同一条规则再跑一遍（重复执行 / run_count 多加）。db.batch 整批回滚。
    await db.batch([
      finishRunStatement(db, runId, "ok", result, null),
      advanceRuleStatement(db, rule.id, nowIsoText, nextRunIso, true),
    ]);
    return {ruleId: rule.id, status: "ok", nextRunAt: nextRunIso};
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 失败仍推进游标：否则同一规则每小时重复失败，无限堆积执行记录。同样原子提交。
    await db.batch([
      finishRunStatement(db, runId, "failed", null, message),
      advanceRuleStatement(db, rule.id, nowIsoText, nextRunIso, true),
    ]);
    return {ruleId: rule.id, status: "failed", nextRunAt: nextRunIso, error: message};
  }
}

/**
 * cron 入口：扫到期规则并逐条执行。
 *
 * 错过判定（方案 §17-D2）：`next_run_at` 落后 **≤ 24 小时**视为「刚错过」，补跑 1 次；
 * 落后 **> 24 小时**视为陈旧触发点，**不补跑**——只把 next_run_at 推到下一次，
 * 不写执行记录、不增 run_count（否则一天没开机的实例会把积压全部补跑一遍）。
 */
export async function scanDueRules(
  db: PiDb,
  now: Date,
  newRunId: () => string,
  runner?: PiAgentPromptRunner,
): Promise<PiFireResult[]> {
  const due = await dueRules(db, toIso(now));
  const results: PiFireResult[] = [];
  for (const rule of due) {
    // 逐条隔离：单条规则的 D1 抖动（如 startRun 抛错）不得中断整批扫描，
    // 否则当小时剩余到期规则全部不执行。这里记一条 failed，游标不推，下小时重扫。
    try {
      if (!shouldRunMissed(now, rule)) {
        const next = computeNextRun(rule.scheduleSpec, rule.timezone, now);
        if (next === null) {
          await disableRule(db, rule.id);
          results.push({
            ruleId: rule.id, status: "failed", nextRunAt: null,
            error: "no valid schedule within 400 days",
          });
        } else {
          await skipRule(db, rule.id, toIso(next));
          results.push({ruleId: rule.id, status: "ok", nextRunAt: toIso(next)});
        }
        continue;
      }
      results.push(await fireRule(db, rule, rule.ownerUserId, now, newRunId(), runner));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.push({
        ruleId: rule.id, status: "failed", nextRunAt: rule.nextRunAt, error: message,
      });
    }
  }
  return results;
}

/** 刚错过（≤24h）或无 next_run_at → 该跑；落后 >24h → 跳过（推下一次）。 */
export function shouldRunMissed(now: Date, rule: PiRule): boolean {
  if (!rule.nextRunAt) return true;
  const scheduled = Date.parse(rule.nextRunAt);
  if (Number.isNaN(scheduled)) return true;
  return now.getTime() - scheduled <= MISSED_RUN_TOLERANCE_MS;
}
