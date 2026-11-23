/**
 * 时间格式的单一入口（ADR-0088）。
 *
 * ## 两个存储域
 *
 * - **本项目域**：`pi_*`、6 个 store 表（book-chapter / book-info / fang-yao /
 *   ming-ci / yao-alia / zhong-yao）、`webhook_*`、`ext_*` 的 TEXT 时间列 —
 *   统一 `YYYY-MM-DD HH:MM:SS`（UTC，19 字符定长，代号 `T19`）。
 * - **上游 / 框架域**：`items` / `feeds` / `pages` / `channels` / `settings`
 *   （上游核心表）与 `auth_*` / `oauth_*`（better-auth 自己写）— 统一 ISO 8601
 *   带 `Z`（代号 `ISO`）。这两域的写入方不是本项目：上游 FeedDb 用
 *   `new Date().toISOString()`，better-auth 内部产生 ISO 或 `YYYY-MM-DD HH:MM:SS.SSS`。
 *
 * 两个域内部各自 100% 单一格式，跨域读取一律走 `toInstant()`，SQL 里的比较与
 * 排序一律走 `unixepoch()`——调用方不需要知道某一列属于哪个域。
 *
 * ## 为什么不能只留一种
 *
 * `T19` 定长、可直接字符串比较、走索引，本项目域用它最省；`ISO` 带 `Z`，是
 * `new Date()` 唯一能跨运行时正确解析的写法（不带时区的写法会被按**本地**时区
 * 解释），框架域必须留它。把上游 9,506 行 `items` 迁成 `T19` 要改全部写入路径
 * 并与上游长期冲突，收益为零（该列本就 100% 一致）。详见 ADR-0088「例外」。
 *
 * ## 命名说明
 *
 * `toIso()` / `nowIso()` 产出的是 `T19`（不是 ISO 8601）——这两个名字是历史遗留，
 * 全仓 90 处调用点都依赖它们，改名会制造一轮纯噪音 diff。**要 ISO 请用
 * `nowInstant()`**。
 *
 * ## 禁止
 *
 * 新代码不要直接 `toISOString()` 写库（用 `nowInstant()` 或 `nowIso()`）、
 * 不要 `Date.now()` 写 `*_at` 列（用 `toIso()`）、不要用 `CURRENT_TIMESTAMP`
 * （时钟源不可注入，测试无法固定时间）。
 */

/** `T19` 的字符长度。定长是字符串比较与索引前缀的前提。 */
export const DB_TIME_LENGTH = 19;

/** 日聚合键的字符长度（`YYYY-MM-DD`）。 */
export const DAY_KEY_LENGTH = 10;

/** 行尾是 `Z` 或 `±HH:MM` / `±HHMM` 才算自带时区。 */
const ZONE_SUFFIX_PATTERN = /(?:Z|[+-]\d{2}:?\d{2})$/u;
// better-auth 的列是 camelCase（`createdAt`），所以允许大写；仍限死标识符字符集，
// 因为这段列名会拼进 SQL。
const COLUMN_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** `Date` → `YYYY-MM-DD HH:MM:SS`（UTC）。本项目域的唯一写库格式。 */
export function toIso(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, DB_TIME_LENGTH);
}

/** 当前时刻的 `T19`。 */
export function nowIso(): string {
  return toIso(new Date());
}

/**
 * 当天 UTC 零点的 `T19`（ADR-0094 D1）：取 `nowIso()` 的日期部分拼 `00:00:00`。
 * 任务 `start_at` 的缺省值——与迁移 0217 的 `date(...) || ' 00:00:00'` 同一 UTC 日界口径。
 * 不用本地 `new Date(y,m,d,0,0,0)`：UTC+8 下本地 00:00~08:00 对应 UTC 前一天，
 * 混用会让存储与前端分组错开一天（R8）。
 */
export function todayUtcStart(): string {
  return `${nowIso().slice(0, 10)} 00:00:00`;
}

/** 当前时刻的 ISO 8601（上游 / 框架域与传输层用）。 */
export function nowInstant(): string {
  return new Date().toISOString();
}

/**
 * 任意存量写法 → ISO 8601（UTC，带 `Z`）。无法解析返回 `null`。
 *
 * 支持 5 种实测写法：
 * - `Date` 对象
 * - 13 位毫秒整数、10 位秒整数（`ext_*` 表的 `*_at_ms`）
 * - `T19`（`2026-11-22 03:41:23`）
 * - `T23`（`2026-10-17 07:05:00.639`，D1 绑定 `Date` 对象时产生）
 * - `ISO`（`2026-09-22T03:57:25.158Z`）
 *
 * **不带时区后缀的写法一律按 UTC 补 `Z`**：`2026-11-22T03:41:23`（有 `T`、无 `Z`）
 * 同样视为 UTC，否则 V8 会按运行时本地时区解释，非 UTC 部署整体偏一个时区。
 */
export function toInstant(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    // 10 位是秒，13 位是毫秒；按量级判，不按列名猜。
    const ms = Math.abs(value) < 1_000_000_000_000 ? value * 1000 : value;
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "") return null;
  // 纯数字字符串（D1 偶尔把 INTEGER 列读成字符串）按毫秒/秒处理。
  if (/^\d{10,13}$/u.test(text)) return toInstant(Number(text));
  const normalized = text.replace(" ", "T");
  const isoish = ZONE_SUFFIX_PATTERN.test(normalized) ? normalized : `${normalized}Z`;
  const date = new Date(isoish);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** 任意存量写法 → epoch 毫秒。无法解析返回 `null`。 */
export function toEpochMs(value: unknown): number | null {
  const instant = toInstant(value);
  return instant === null ? null : Date.parse(instant);
}

/** `Date` → `YYYY-MM-DD`（日聚合键，UTC）。 */
export function toDayKey(date: Date): string {
  return date.toISOString().slice(0, DAY_KEY_LENGTH);
}

function quoteColumn(column: string): string {
  if (!COLUMN_NAME_PATTERN.test(column)) {
    // fast-fail：列名进的是拼接 SQL，非法标识符直接抛，不做静默转义。
    throw new Error(`invalid column name for time normalization: ${column}`);
  }
  return `"${column}"`;
}

/** 数值分支：11 位以上按毫秒，以下按秒；与 `toInstant` 的量级判定同一条线。 */
const EPOCH_MS_THRESHOLD = 100_000_000_000;

/**
 * SQL 片段：把一列归一成目标格式。
 *
 * 迁移 0212 与本文件共用同一段表达式——SQL 文件不能在运行时 import，两处写法
 * 一致由 `tests/unit/datetime-unification.test.ts` 读文件比对。
 *
 * 输入分支：
 * - 数值（`integer` / `real`）：11 位以上按毫秒（除以 1000 保留毫秒），以下按秒；
 * - 文本：`strftime` 同时认 `YYYY-MM-DD HH:MM:SS[.SSS]` 与
 *   `YYYY-MM-DDTHH:MM:SS[.SSS]Z`，且**不带时区标记的一律按 UTC**；
 * - 解析失败：`COALESCE` 保留原值，不写 `NULL`（宁可留脏值也不丢数据）。
 */
function dbTimeSql(column: string, target: TimeTarget): string {
  const col = quoteColumn(column);
  const format = target === "iso" ? "%Y-%m-%dT%H:%M:%fZ" : "%Y-%m-%d %H:%M:%S";
  return (
    `CASE` +
    ` WHEN typeof(${col}) IN ('integer', 'real')` +
    ` AND CAST(${col} AS INTEGER) >= ${EPOCH_MS_THRESHOLD}` +
    ` THEN strftime('${format}', CAST(${col} AS REAL) / 1000.0, 'unixepoch')` +
    ` WHEN typeof(${col}) IN ('integer', 'real')` +
    ` THEN strftime('${format}', CAST(${col} AS REAL), 'unixepoch')` +
    ` ELSE COALESCE(strftime('${format}', ${col}), ${col})` +
    ` END`
  );
}

/** 归一的目标格式：本项目域 `t19`，上游 / 框架域 `iso`。 */
export type TimeTarget = "t19" | "iso";

/** SQL 片段：把一列归一成 ISO 8601。 */
export function dbTimeToIsoSql(column: string): string {
  return dbTimeSql(column, "iso");
}

/** SQL 片段：把一列归一成 `T19`。 */
export function dbTimeToT19Sql(column: string): string {
  return dbTimeSql(column, "t19");
}

export interface MixedTimeColumn {
  readonly table: string;
  readonly column: string;
  /** 该列所属域的目标格式。 */
  readonly target: TimeTarget;
}

/**
 * 「同一列混存多种写法」的清单（迁移 0212 与单测共用）。
 *
 * 目标格式跟着**域**走：上游核心表与框架表归 `iso`，本项目域的表归 `t19`。
 * 判断依据是「这一列的写入方是谁」，不是「哪种格式更好看」。
 */
export const MIXED_TIME_COLUMNS: readonly MixedTimeColumn[] = [
  {table: "settings", column: "created_at", target: "iso"},
  {table: "settings", column: "updated_at", target: "iso"},
  {table: "channels", column: "created_at", target: "iso"},
  {table: "channels", column: "updated_at", target: "iso"},
  {table: "pages", column: "created_at", target: "iso"},
  {table: "pages", column: "updated_at", target: "iso"},
  {table: "auth_session", column: "createdAt", target: "iso"},
  {table: "auth_account", column: "createdAt", target: "iso"},
  {table: "auth_account", column: "updatedAt", target: "iso"},
  // `ext_content_audit` 属本项目域：两个 INSERT（extContentAudit / extContentCorrection）
  // 都不显式写 created_at，走 DEFAULT CURRENT_TIMESTAMP，故目标格式是 T19。
  // 历史上有过 epoch 毫秒写法（audit-handlers 的 CREATED_AT_MS 就是为它写的兜底），
  // 本实例实测 49 行全 T19，迁移对它是恒等变换。
  {table: "ext_content_audit", column: "created_at", target: "t19"},
];
