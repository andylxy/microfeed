/**
 * Pi 规则调度数学（纯函数，服务端与浏览器共用）。
 *
 * 为什么住在 `src/shared`：后台规则表单要做「未来 3 次运行」实时预览，
 * 预览必须与 cron 真正执行时用的是**同一份**算法。若在组件里复制一份，
 * 两份实现会随时间漂移（改一处忘另一处），届时预览说 09:00、实际 10:00。
 *
 * `schedule_spec` 语法（本项目自定义，紧凑且可读）：
 * - `every:<minutes>`            每 N 分钟（1..1440）
 * - `daily:<HH>:<MM>`            每天某时刻（规则自己的时区）
 * - `weekly:<0-6[,0-6...]>:<HH>:<MM>` 每周某几天（0=周日，逗号多选）
 * - `monthly:<1-31>:<HH>:<MM>`   每月某日（该日不存在的月份整月跳过）
 * - `once:<ISO-8601>`            一次性
 *
 * 时区只支持 `UTC` 与 `Asia/Shanghai`（0 次/年 DST，无需夏令时分支）；
 * 其他值返回 null（调用方据此判 spec 非法，不猜时区库）。
 *
 * 日历遍历硬上限 400 天：超限仍无合法时刻返回 null（防非法 spec 造成死循环）。
 */

import {PI_RULE_MAX_DAYS} from "./Pi";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export type PiSchedule =
  | {kind: "every"; minutes: number}
  | {kind: "daily"; hour: number; minute: number}
  | {kind: "weekly"; weekdays: number[]; hour: number; minute: number}
  | {kind: "monthly"; dayOfMonth: number; hour: number; minute: number}
  | {kind: "once"; at: string};

/** Pi 全局时区：AI 理解「今天 / 明天早上8点」、规则的 cron 判「今天」都按它算。 */
export const PI_TIMEZONE = "Asia/Shanghai";

/** 快捷组：工作日 / 周末 / 每天（与 Talorys 的 preset 一一对应）。 */
export const PI_SCHEDULE_WEEKDAY_PRESETS: Record<string, number[]> = {
  workdays: [1, 2, 3, 4, 5],
  weekend: [0, 6],
  everyday: [0, 1, 2, 3, 4, 5, 6],
};

export function isValidTime(hour: number, minute: number): boolean {
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 &&
    Number.isInteger(minute) && minute >= 0 && minute <= 59;
}

/** 时区 → UTC 偏移分钟；不认识返回 null（只支持两个确定值）。 */
export function tzOffsetMinutes(timezone: string): number | null {
  if (timezone === "UTC") return 0;
  if (timezone === "Asia/Shanghai") return 480;
  return null;
}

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
    // 周几段支持逗号多选：`weekly:1,3,5:09:00`；老格式 `weekly:5:17:00` 仍解析为单天。
    const segments = parts.split(":");
    const rawDays = segments[0] ?? "";
    const [h = -1, m = -1] = [Number(segments[1]), Number(segments[2])];
    const weekdays = normalizeWeekdays(rawDays);
    if (weekdays === null || !isValidTime(h, m)) return null;
    return {kind: "weekly", weekdays, hour: h, minute: m};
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

/** 逗号分隔的周几 → 去重升序数组；任一段非法返回 null。 */
function normalizeWeekdays(raw: string): number[] | null {
  if (raw === "") return null;
  const days = new Set<number>();
  for (const piece of raw.split(",")) {
    const day = Number(piece);
    if (!Number.isInteger(day) || day < 0 || day > 6) return null;
    days.add(day);
  }
  return [...days].sort((a, b) => a - b);
}

/** 把周几数组拼回 spec 段（逗号形式，升序）。 */
export function formatWeekdays(weekdays: number[]): string {
  return [...new Set(weekdays)].sort((a, b) => a - b).join(",");
}

/**
 * 下一次触发时刻；无法在 400 天内找到合法时刻返回 null。
 *
 * 逐日遍历统一覆盖 daily/weekly/monthly，`every` 直接按毫秒推进不参与遍历。
 * `once` 在目标时刻已过时返回 null —— 这是「算下一次」的语义（没有下一次）。
 * 执行侧不能复用这个 null 当「spec 非法」，见 `scheduling.ts` 的 once 分流。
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
    if (schedule.kind === "weekly" && !schedule.weekdays.includes(localDate.getUTCDay())) continue;
    if (schedule.kind === "monthly" && localDate.getUTCDate() !== schedule.dayOfMonth) continue;
    if (candidateLocal > localNow) return new Date(candidateLocal - offset * MINUTE_MS);
  }
  return null;
}

/**
 * 未来 `count` 次触发时刻（表单预览用）。
 *
 * 从 `after` 起反复调 `computeNextRun`，每次把游标推到上一次结果。
 * 任一步返回 null 即停止（`once` 只有一次，`monthly:31` 在 400 天内无解时也提前结束）。
 */
export function nextRuns(
  spec: string,
  timezone: string,
  after: Date,
  count = 3,
): Date[] {
  const out: Date[] = [];
  let cursor = after;
  for (let i = 0; i < count; i += 1) {
    const next = computeNextRun(spec, timezone, cursor);
    if (!next) break;
    out.push(next);
    cursor = next;
  }
  return out;
}
