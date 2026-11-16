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
