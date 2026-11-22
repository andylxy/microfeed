/**
 * Canonical admin date/time rendering — one fixed numeric format everywhere.
 *
 * 站点要求（2026-10-14，见 AGENTS.md「管理后台国际化」）：后台**所有**日期/时间显示统一为
 * `2026-10-14 11:29:42`（24 小时制，本地时区），不再随语言或操作系统变化。
 *
 * 为什么不用 Intl / `toLocaleString()`：它们随 locale 变（中英下不同，`en` 还带
 * AM/PM），同一个后台在两台机器上会渲染成两种样子；审计、日志这类要「对齐着看」的
 * 时间尤其不能这样。数字格式本身与语言无关，所以这里直接拼字符串。
 *
 * 本地时区：`getFullYear()` 等按运行环境时区求值——浏览器里就是管理员所在时区，
 * 这正是看日志时想要的。注意因此不要在任何服务端渲染路径里用它（workerd 是 UTC）。
 */

/** `0` -> `"00"`. */
function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** Parse to a valid Date, or `null` for anything unparseable. */
function toDate(value: Date | number | string): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** `2026-10-14 11:29:42`. Empty string for an unparseable value. */
export function formatAdminDateTime(value: Date | number | string): string {
  const date = toDate(value);
  if (!date) return "";
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    ` ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
  );
}

/**
 * 数据库时间串（`YYYY-MM-DD HH:MM:SS`，**UTC**）→ 本地 `2026-10-14 11:29:42`。
 *
 * 解析前必须补 `T` + `Z`：`new Date("2026-10-14 11:29:42")` 在 V8 里按**本地**时区
 * 解释，把 UTC 串直接喂进去会整体偏一个时区（东八区就差 8 小时）。
 * 已经带 `T` 的完整 ISO 串原样解析；空值或不可解析返回空串。
 */
export function formatAdminDbDateTime(value: string | null | undefined): string {
  if (!value) return "";
  const ms = Date.parse(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  return Number.isFinite(ms) ? formatAdminDateTime(ms) : "";
}
