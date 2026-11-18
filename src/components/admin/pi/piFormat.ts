/**
 * Pi 后台三个只读 tab（审计 / 规则待确认 / 用量）共用的小工具。
 *
 * 单独成文件是为了不再三处各写一份：错误信息读取与时间格式化都属于
 * 「同一件事在多个 tab 里重复」的典型。
 */

import {formatAdminDateTime} from "@/client/admin-date-format";

/**
 * 读后端的错误文案。
 *
 * 服务端 `localizedError` 已经把 `errors.pi.*` 键翻成当前管理语言，body 形如
 * `{"error": "..."}`；这里直接取用，不再按 HTTP 状态码猜是哪个错误键
 * （409 既可能是版本不符，也可能是已过期）。
 */
export async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as {error?: unknown} | null;
  return typeof body?.error === "string" && body.error.length > 0 ? body.error : fallback;
}

/**
 * 后端写库时间是 UTC 秒精度的 `YYYY-MM-DD HH:MM:SS`，`new Date()` 会按本地时区
 * 解释它（差一个时区偏移）。补 `T` + `Z` 明确标注 UTC，再交给后台统一格式化。
 */
export function formatPiTime(value: string | null): string {
  if (!value) return "—";
  return formatAdminDateTime(`${value.replace(" ", "T")}Z`) || value;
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
 * 后端时间是 UTC 秒精度 `YYYY-MM-DD HH:MM:SS` 或 ISO；统一补 `T`+`Z` 后按
 * 毫秒差分档。<60 秒显示「刚刚」，超过 30 天退回绝对时间（相对值失去意义）。
 * 纯函数，可测。
 */
export function formatPiRelative(value: string | null, labels: RelativeTimeLabels): string {
  if (!value) return "—";
  const iso = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return value;
  const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));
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
