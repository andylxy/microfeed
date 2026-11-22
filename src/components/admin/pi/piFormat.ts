/**
 * Pi 后台三个只读 tab（审计 / 规则待确认 / 用量）共用的小工具。
 *
 * 单独成文件是为了不再三处各写一份：错误信息读取与时间格式化都属于
 * 「同一件事在多个 tab 里重复」的典型。
 *
 * 另含笔记任务清单的纯函数（`taskStats` / `toggleTaskLine`，ADR-0086 从
 * `PiWriterEditor` 迁出）——换用 `AdminMarkdownEditor` 后编辑器组件退役，
 * 但左栏任务徽章与预览任务勾选仍要用这两个纯函数，故落到这份共享工具里。
 */

import {formatAdminDbDateTime} from "@/client/admin-date-format";
import {toInstant} from "@/shared/DateTime";

// ── 笔记任务清单纯函数（ADR-0086，原 PiWriterEditor）─────────────

const TASK_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](\s|$)/;
const FENCE_LINE = /^(\s*)(`{3,}|~{3,})(.*)$/;

function fencedLines(lines: string[]): boolean[] {
  let marker: {char: string; len: number} | null = null;
  return lines.map((line) => {
    const match = FENCE_LINE.exec(line);
    const fence = match?.[2];
    const rest = match?.[3] ?? "";
    if (marker) {
      const closes =
        fence !== undefined &&
        fence.charAt(0) === marker.char &&
        fence.length >= marker.len &&
        rest.trim() === "";
      if (closes) marker = null;
      return true;
    }
    if (fence !== undefined) {
      marker = {char: fence.charAt(0), len: fence.length};
      return true;
    }
    return false;
  });
}

/** 翻转指定 0-based 行的任务勾选；fenced code 内不改。纯函数，供预览任务勾选复用。 */
export function toggleTaskLine(text: string, line: number): string {
  const lines = text.split("\n");
  const cur = lines[line] ?? "";
  const m = TASK_RE.exec(cur);
  if (!m || fencedLines(lines)[line]) return text;
  const idx = (m[1] ?? "").length + 1;
  lines[line] = cur.slice(0, idx) + (m[2] === " " ? "x" : " ") + cur.slice(idx + 1);
  return lines.join("\n");
}

/** 任务统计：整段正文里 done/total，fenced code 内不计。纯函数。 */
export function taskStats(text: string): {done: number; total: number} {
  let done = 0;
  let total = 0;
  const lines = text.split("\n");
  const fenced = fencedLines(lines);
  for (const [i, line] of lines.entries()) {
    const m = fenced[i] ? null : TASK_RE.exec(line);
    if (m) {
      total++;
      if (m[2] !== " ") done++;
    }
  }
  return {done, total};
}

// ── 时间 / 错误文案 ───────────────────────────────────────────

/**
 * 读后端的错误文案。
 *
 * 端点用 `serviceError(error, request)` 收尾时，服务端 `localizedError` 已经把
 * `errors.pi.*` 键翻成当前管理语言，body 形如 `{"error": "..."}`；这里直接取用，
 * 不再按 HTTP 状态码猜是哪个错误键（409 既可能是版本不符，也可能是已过期）。
 *
 * 端点漏传 request 时会退化成 `AppError.message`（构造期按默认语言翻好），
 * 中文后台就会看到英文文案，故端点侧必须带 request。
 */
export async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as {error?: unknown} | null;
  return typeof body?.error === "string" && body.error.length > 0 ? body.error : fallback;
}

/**
 * 后端写库时间是 UTC（`T19` 或 ISO），`new Date()` 直接喂 `T19` 会按本地时区解释
 * （差一个时区偏移）。解析统一走 `formatAdminDbDateTime`：它认得两种写法、补 `T`+`Z`
 * 标注 UTC，再交给后台统一格式化。
 */
export function formatPiTime(value: string | null): string {
  if (!value) return "—";
  return formatAdminDbDateTime(value) || value;
}

/** 相对时间文案包：由调用方按当前管理语言传，本文件不 import i18n。 */
export interface RelativeTimeLabels {
  justNow: string;
  second: string;
  minute: string;
  hour: string;
  day: string;
  /** 中文传「前」（紧跟数字后），英文传「 ago」（自带前导空格）。 */
  suffix: string;
}

/**
 * 从 i18n 的 t 构造相对时间文案包，消除各 tab 重复 6 行的写法。
 * t 只按 key 取字符串，这里用最窄的结构类型，piFormat 不依赖 i18n 实现。
 */
export function piRelativeLabels(t: (key: string) => string): RelativeTimeLabels {
  return {
    justNow: t("pi.ui.justNow"),
    second: t("pi.ui.relativeSecond"),
    minute: t("pi.ui.relativeMinute"),
    hour: t("pi.ui.relativeHour"),
    day: t("pi.ui.relativeDay"),
    suffix: t("pi.ui.relativeTimeSuffix"),
  };
}

/**
 * 相对时间（talorys 风格的「3 分钟前」）。
 *
 * 后端时间是 UTC 的 `T19` 或 ISO；解析走 `toInstant`（两种写法都认），再按毫秒
 * 差分档。<60 秒显示「刚刚」，超过 30 天退回绝对时间（相对值失去意义）。纯函数，可测。
 */
export function formatPiRelative(value: string | null, labels: RelativeTimeLabels): string {
  if (!value) return "—";
  const instant = toInstant(value);
  if (instant === null) return value;
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(instant)) / 1000));
  if (seconds < 60) return labels.justNow;

  let amount: number;
  let unit: string;
  if (seconds < 3600) {
    amount = Math.floor(seconds / 60);
    unit = labels.minute;
  } else if (seconds < 86400) {
    amount = Math.floor(seconds / 3600);
    unit = labels.hour;
  } else if (seconds < 2592000) {
    amount = Math.floor(seconds / 86400);
    unit = labels.day;
  } else {
    return formatPiTime(value);
  }
  return `${amount}${unit}${labels.suffix}`;
}
