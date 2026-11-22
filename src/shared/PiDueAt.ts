/**
 * `pi_task.due_at` 的格式契约（D04）。
 *
 * 为什么必须有契约：`due_at` 的三个写入口（任务页表单、Zod schema、AI 工具）
 * 原先各自为政 —— 数据库里可能同时存在 `2026-11-21 23:59:59`、`2026-11-21T23:59:59Z`、
 * `2026/12/01`。而摘要聚合与逾期筛选用的是**字符串比较**（走索引），
 * 字典序在同一位置遇到空格(0x20) 与 `T`(0x54) 会判错：
 *
 *   '2026-11-21 23:59:59' <= '2026-11-21T14:16:49.000Z'  →  1（true）
 *
 * 即「今天 23:59 到期」的任务会被整天判成已逾期。所以统一归一化成
 * `YYYY-MM-DD HH:MM:SS`（UTC，19 字符，定长），字典序与时间序一致。
 *
 * 本函数只做格式归一，不做业务判断（是否已过、是否今天）；时区换算一律 UTC，
 * 与 `pi_rule_run.started_at` / `pi_rule.next_run_at` 的口径保持一致。
 */

import {pad2} from "./StringUtils";

/** 归一化结果：`YYYY-MM-DD HH:MM:SS`（UTC）；无法解析返回 null。 */
const CANONICAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/u;

/** 单看日期的输入（`2026-12-01`）按当日 UTC 00:00:00 处理。 */
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** 无时区标记的日期时间（空格或 T 分隔）：一律按 UTC 解释，不落本地时区。 */
const NAIVE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/u;

/** 带时区标记的 ISO8601（`Z` 或 `±HH:MM`）：交给 `Date.parse` 换算成绝对时刻。 */
const ZONED_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/u;

/** 毫秒时间戳 → `YYYY-MM-DD HH:MM:SS`（UTC）。 */
function formatUtc(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ` +
    `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`;
}

/** 用 UTC 组装并回读校验，拦掉 `2026-02-31` 这类溢出成下个月的非法日期。 */
function fromParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day || check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second
  ) {
    return null;
  }
  return formatUtc(ms);
}

/**
 * 把任意受支持的写法归一成 `YYYY-MM-DD HH:MM:SS`（UTC）。
 *
 * 支持：`YYYY-MM-DD`、`YYYY-MM-DD HH:MM`、`YYYY-MM-DD HH:MM:SS`、
 * `YYYY-MM-DDTHH:MM(:SS)`、带 `Z` 或 `±HH:MM` 的 ISO8601。
 * 返回值已定长 19 字符，可直接与同格式串做字典序比较。
 */
export function normalizeDueAt(raw: string): string | null {
  const text = raw.trim();
  if (text === "") return null;

  if (CANONICAL_PATTERN.test(text)) {
    const [, y, mo, d, h, mi, s] = CANONICAL_PATTERN.exec(text) ?? [];
    return fromParts(Number(y), Number(mo), Number(d), Number(h), Number(mi), Number(s));
  }

  const dateOnly = DATE_ONLY_PATTERN.exec(text);
  if (dateOnly) {
    return fromParts(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]), 0, 0, 0);
  }

  if (ZONED_PATTERN.test(text)) {
    const ms = Date.parse(text);
    return Number.isNaN(ms) ? null : formatUtc(ms);
  }

  const naive = NAIVE_PATTERN.exec(text);
  if (naive) {
    return fromParts(
      Number(naive[1]), Number(naive[2]), Number(naive[3]),
      Number(naive[4]), Number(naive[5]), Number(naive[6] ?? 0),
    );
  }

  return null;
}

/**
 * 某一时区当天的时间窗，返回 `[start, end)` 的 UTC 规范串。
 *
 * 摘要要按**规则自己的时区**判「今天」，不能按 UTC 判 —— 否则北京时间
 * 早上 7 点的摘要会把「今天」算成前一天的 08:00 起。
 */
export function localDayWindowUtc(
  at: Date,
  offsetMinutes: number,
): {start: string; end: string} {
  const DAY_MS = 24 * 60 * 60_000;
  const localNow = at.getTime() + offsetMinutes * 60_000;
  const localMidnight = localNow - (localNow % DAY_MS);
  const startMs = localMidnight - offsetMinutes * 60_000;
  return {start: formatUtc(startMs), end: formatUtc(startMs + DAY_MS)};
}
