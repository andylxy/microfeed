/**
 * 只读审计流水与查询（ADR-0077 D3 / ADR-0095）。
 *
 * 三条硬约束：
 * 1. **不单独成事务**——5 个自动写工具调 `prepareActionLog()` 拿 prepared statement，
 *    和自己的业务写、`prepareUsage()` 一起塞进同一个 `db.batch`，任一步失败整批回滚，
 *    不留「写了目标表却无审计」的行。
 * 2. **列表是管理员全量视图**（ADR-0095 D2）——不按 owner 过滤，`LEFT JOIN auth_user`
 *    取操作人。前提：`content:pi-audit:read` 只授超管，普通账号打不开 pi/audit。
 * 3. **只读**（ADR-0095 D1）——回滚原语已退役。`rolled_back_at` 列与 `rollback` flag
 *    值保留供历史数据读，不再写入，也没有任何写路径。
 *
 * 表名只认 `TARGET_SNAPSHOT_COLUMNS` 的键（键集由 shared 的 `PiAuditTargetTable` 类型约束，不接受外部传入），
 * 列名全部静态。
 */

import {DAY_KEY_LENGTH} from "@/shared/DateTime";
import {randomShortUUID} from "@/shared/StringUtils";
import {
  PI_ACTION_FLAGS,
  PI_ACTION_LOG_KEEP,
  PI_ACTION_SOURCES,
  PI_AUDIT_FILTER_TEXT_MAX,
  isPiAuditTargetTable,
  type PiActionFlag,
  type PiActionLog,
  type PiActionSource,
  type PiAuditTargetTable,
} from "@/shared/Pi";
import type {PiDb, PiDbPreparedStatement} from "./types";
import {asText, nullableText, nowIso} from "./store";

/**
 * `pi_rule` 参与快照的列清单单独导出——`pending-actions` 的 `readRuleRow` 复用同一份。
 */
export const PI_RULE_SNAPSHOT_COLUMNS = [
  "name", "kind", "message", "schedule_spec", "timezone", "enabled", "next_run_at",
] as const;

/**
 * 允许被审计的目标表 → 快照列清单。
 *
 * 只收 5 个自动写工具会写的 4 张表。`before_json`/`after_json` 只含下列清单的列子集：
 * `updated_at` 不含在内（每次写都会变，进快照只增加噪音）。
 * 键集由 `Record<PiAuditTargetTable, …>` 与 shared 的真源强绑定：少一张表或多一张表都编译不过。
 */
const TARGET_SNAPSHOT_COLUMNS: Record<PiAuditTargetTable, readonly string[]> = {
  pi_fact: ["content", "category", "source", "status", "superseded_by", "valid_from", "valid_until"],
  pi_note: ["title", "content", "project_key", "update_note"],
  pi_task: ["title", "description", "status", "priority", "due_at", "project_key", "completed_at"],
  pi_rule: PI_RULE_SNAPSHOT_COLUMNS,
};

/** 白名单断言：表名只认 shared 的 4 张表，不接受外部传入。 */
function assertTargetTable(targetTable: string): asserts targetTable is PiAuditTargetTable {
  if (!isPiAuditTargetTable(targetTable)) {
    throw new Error(`pi action log: unsupported target table ${targetTable}`);
  }
}

/** 取某张表的快照列（调用前已由 `assertTargetTable` 收窄）。 */
function columnsFor(targetTable: string): readonly string[] {
  assertTargetTable(targetTable);
  return TARGET_SNAPSHOT_COLUMNS[targetTable];
}

export interface PiActionEntry {
  ownerUserId: string;
  tool: string;
  targetTable: string;
  targetId: string;
  beforeJson: string | null;
  afterJson: string | null;
  source: PiActionSource;
  flag?: PiActionFlag;
}

function rowToActionLog(row: Record<string, unknown>): PiActionLog {
  const flag = asText(row.flag);
  const source = asText(row.source);
  const name = nullableText(row.owner_name);
  const email = nullableText(row.owner_email);
  return {
    id: asText(row.id),
    ownerUserId: asText(row.owner_user_id),
    ownerLabel: name ?? email ?? asText(row.owner_user_id),
    tool: asText(row.tool),
    targetTable: asText(row.target_table),
    targetId: asText(row.target_id),
    beforeJson: nullableText(row.before_json),
    afterJson: nullableText(row.after_json),
    source: (PI_ACTION_SOURCES.includes(source as PiActionSource)
      ? source
      : "agent") as PiActionSource,
    flag: (PI_ACTION_FLAGS.includes(flag as PiActionFlag) ? flag : "normal") as PiActionFlag,
    rolledBackAt: nullableText(row.rolled_back_at),
    writtenAt: asText(row.written_at),
  };
}

/**
 * flag 判定（`PI_ACTION_FLAG_RULES` 三档）。
 *
 * 现在只可能产出 `normal` 与 `supersede`（同一条 `pi_fact` 由 active 转 historical）。
 *
 * 另两档不在这里：`delete` 由规则删除确认显式传入（见 `confirmPendingAction`）；
 * `cross_project` 需要「调用方当前项目」的上下文，而 `pi_session` 没有项目列、
 * 工具层拿不到，本票不产出（方案 §22 偏差记录），值留在枚举里供历史数据读。
 */
export function resolveFlag(tool: string): PiActionFlag {
  return tool === "writeFactCorrect" ? "supersede" : "normal";
}

/** 目标行 → 快照 JSON（列顺序固定，便于人工比对）；行不存在返回 null。 */
export function snapshotRow(
  targetTable: string,
  row: Record<string, unknown> | null,
): string | null {
  const columns = columnsFor(targetTable);
  if (!row) return null;
  const snapshot: Record<string, unknown> = {};
  for (const column of columns) {
    const value = row[column];
    snapshot[column] = value == null ? null : value;
  }
  return JSON.stringify(snapshot);
}

/**
 * 整行快照：删除动作的 `before_json` 用它，保留建表所需全部列，
 * 供人照 JSON 手工重建被删的行（ADR-0095 D1 起不再有一键回滚）。
 */
export function snapshotFullRow(row: Record<string, unknown> | null): string | null {
  return row === null ? null : JSON.stringify(row);
}

/** 只生成 statement，不执行——写工具把它塞进同一 `db.batch`。
 *
 *  `guard` 让审计行只在本次业务写真正生效时才落库：并发第二次调用时不留
 *  「审计说写成功、目标表其实没动」的假记录。 */
export function prepareActionLog(
  db: PiDb,
  entry: PiActionEntry,
  now: string = nowIso(),
  id: string = randomShortUUID(),
  guard?: {sql: string; binds: unknown[]},
): PiDbPreparedStatement {
  assertTargetTable(entry.targetTable);
  const columns =
    "(id, owner_user_id, tool, target_table, target_id, before_json, after_json, source, flag, written_at, created_at)";
  const values = [id, entry.ownerUserId, entry.tool, entry.targetTable, entry.targetId,
    entry.beforeJson, entry.afterJson, entry.source, entry.flag ?? "normal", now, now];
  if (!guard) {
    return db.prepare(`INSERT INTO pi_action_log ${columns} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(...values);
  }
  return db.prepare(
    `INSERT INTO pi_action_log ${columns} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`,
  ).bind(...values, ...guard.binds);
}

export interface PiActionLogQuery {
  flag?: string;
  source?: string;
  /** 工具名精确匹配（`writeFact` 这类代码内固定字符串）。 */
  tool?: string;
  /** 目标表，取值见 `PI_AUDIT_TARGET_TABLES`。 */
  targetTable?: string;
  /** 按操作人筛（全量视图下的可选收窄）。 */
  ownerUserId?: string;
  /** 起始日：十位日期补 `00:00:00`，完整 T19 原样用。 */
  from?: string;
  /** 截止日：十位日期补 `23:59:59`，完整 T19 原样用。 */
  to?: string;
  /** 关键词：搜 before/after JSON 全文，外加 `target_id` 等值命中。 */
  keyword?: string;
  cursorWrittenAt?: string;
  cursorId?: string;
  limit?: number;
}

/** 十位日期补当日首末时刻；已带时刻的（T19）原样用。 */
function dayBoundary(value: string, end: boolean): string {
  return value.length === DAY_KEY_LENGTH ? `${value} ${end ? "23:59:59" : "00:00:00"}` : value;
}

/**
 * 管理员全量列表，keyset 分页 `(written_at, id) DESC`，禁 OFFSET。
 *
 * 走 `pi_action_log_written (written_at, id)` 反向扫，最多 limit 行；`auth_user` 按主键点查。
 * 关键词分支是 `LIKE '%…%'`，没有可用的索引前缀 → 该分支必然全表扫；
 * 单账号上限 `PI_ACTION_LOG_KEEP=2000` 把扫描面封住，页面默认还带时间范围收窄。
 * d1scan:ignore 条件由运行时按筛选动态拼接，静态规划无法还原具体形态；带索引的常规分支见上。
 */
export async function listActionLogs(
  db: PiDb,
  query: PiActionLogQuery = {},
): Promise<PiActionLog[]> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (query.flag) {
    clauses.push("l.flag = ?");
    binds.push(query.flag);
  }
  if (query.source) {
    clauses.push("l.source = ?");
    binds.push(query.source);
  }
  if (query.tool) {
    clauses.push("l.tool = ?");
    binds.push(query.tool);
  }
  if (query.targetTable) {
    clauses.push("l.target_table = ?");
    binds.push(query.targetTable);
  }
  if (query.ownerUserId) {
    clauses.push("l.owner_user_id = ?");
    binds.push(query.ownerUserId);
  }
  if (query.from) {
    clauses.push("l.written_at >= ?");
    binds.push(dayBoundary(query.from, false));
  }
  if (query.to) {
    clauses.push("l.written_at <= ?");
    binds.push(dayBoundary(query.to, true));
  }
  if (query.keyword) {
    const needle = query.keyword.slice(0, PI_AUDIT_FILTER_TEXT_MAX);
    clauses.push("(l.before_json LIKE ? OR l.after_json LIKE ? OR l.target_id = ?)");
    binds.push(`%${needle}%`, `%${needle}%`, needle);
  }
  if (query.cursorWrittenAt && query.cursorId) {
    clauses.push("(l.written_at < ? OR (l.written_at = ? AND l.id < ?))");
    binds.push(query.cursorWrittenAt, query.cursorWrittenAt, query.cursorId);
  }
  const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
  binds.push(limit);
  const result = await db.prepare(
    "SELECT l.*, u.name AS owner_name, u.email AS owner_email " +
      "FROM pi_action_log l LEFT JOIN auth_user u ON u.id = l.owner_user_id " +
      `${where} ORDER BY l.written_at DESC, l.id DESC LIMIT ?`,
  ).bind(...binds).all();
  return (result.results ?? []).map(rowToActionLog);
}

/**
 * 淘汰到 `PI_ACTION_LOG_KEEP=2000` 条以内（按 `written_at` 倒序留最新）。
 *
 * 传 `ownerUserId` 只裁该账号；不传（cron 每日）按账号分组各留 2000。
 * 用窗口函数一次扫完，避免逐账号 N 次查询。
 * d1scan:ignore cron 每日全表裁剪，行数上限 2000×账号数；不在请求路径上。
 */
export async function pruneActionLogs(db: PiDb, ownerUserId?: string): Promise<void> {
  const scoped = ownerUserId === undefined ? "" : "WHERE owner_user_id = ?";
  const sql =
    "DELETE FROM pi_action_log WHERE id IN (" +
    "SELECT id FROM (" +
    "SELECT id, ROW_NUMBER() OVER (PARTITION BY owner_user_id ORDER BY written_at DESC, id DESC) AS rn " +
    `FROM pi_action_log ${scoped}` +
    ") WHERE rn > ?)";
  const statement = db.prepare(sql);
  await (ownerUserId === undefined
    ? statement.bind(PI_ACTION_LOG_KEEP)
    : statement.bind(ownerUserId, PI_ACTION_LOG_KEEP)).run();
}
