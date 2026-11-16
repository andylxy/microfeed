/**
 * 自动写的审计流水与回滚（ADR-0077 D3 的补偿机制 ①）。
 *
 * 三条硬约束：
 * 1. **不单独成事务**——5 个自动写工具调 `prepareActionLog()` 拿 prepared statement，
 *    和自己的业务写、`prepareUsage()` 一起塞进同一个 `db.batch`，任一步失败整批回滚，
 *    不留「写了目标表却无审计」的行。
 * 2. **回滚前先比对**——目标行当前快照必须等于 `after_json` 才还原；不等就 409，
 *    避免把用户后续的人工修改覆盖掉。
 * 3. **exactly-once**——认领与还原写在同一个 `db.batch`，且还原/新日志的 WHERE 里
 *    都带「本次认领时间戳」子查询；并发第二次调用 0 行命中，返回首次结果。
 *
 * 表名来自 `TARGET_SNAPSHOT_COLUMNS` 白名单（不接受外部传入），列名全部静态。
 */

import {AppError} from "@/shared/errors";
import {randomShortUUID} from "@/shared/StringUtils";
import {
  PI_ACTION_FLAGS,
  PI_ACTION_LOG_KEEP,
  PI_ACTION_SOURCES,
  type PiActionFlag,
  type PiActionLog,
  type PiActionSource,
} from "@/shared/Pi";
import type {PiDb, PiDbPreparedStatement} from "./types";
import {nowIso} from "./store";
import {PI_ERRORS} from "./errors";

/**
 * 允许被审计与回滚的目标表 → 参与快照比对的列。
 *
 * 只收 5 个自动写工具会写的 4 张表。`before_json`/`after_json` 是「列子集」而非整行：
 * `updated_at` 不含在内（每次写都会变，含进去会让回滚永远对不上）。
 */
const TARGET_SNAPSHOT_COLUMNS: Record<string, readonly string[]> = {
  pi_fact: ["content", "category", "source", "status", "superseded_by", "valid_from", "valid_until"],
  pi_note: ["title", "content", "project_key", "update_note"],
  pi_task: ["title", "description", "status", "priority", "due_at", "project_key", "completed_at"],
  pi_rule: ["name", "kind", "message", "schedule_spec", "timezone", "enabled", "next_run_at"],
};

const TARGET_TABLES = Object.keys(TARGET_SNAPSHOT_COLUMNS);

/**
 * 一次动两行及以上的工具：审计可查但**不能**用单行回滚原语撤销。
 *
 * `writeFactCorrect` 会「新建一行 + 把旧行转 historical」。单行回滚只能把旧行还原成
 * active，新行留在库里成了重复的 active 事实——这比拒绝更糟。撤销纠正的正确方式是
 * 再纠正一次（工具与 UI 都保留原行 id 链），所以这里显式 409，让操作人知道原语不适用。
 */
const MULTI_ROW_ROLLBACK_TOOLS: ReadonlySet<string> = new Set(["writeFactCorrect"]);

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

function asText(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function nullableText(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value);
  return s === "" ? null : s;
}

function rowToActionLog(row: Record<string, unknown>): PiActionLog {
  const flag = asText(row.flag);
  const source = asText(row.source);
  return {
    id: asText(row.id),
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
 * - `supersede`：同一 `pi_fact` 行由 active 转 historical；
 * - `delete`：写操作的目标是软删（本票 5 个工具都不软删，分支保留给软删工具）；
 * - `cross_project`：`pi_note` 的目标 project_key 与调用方所在项目不同。
 */
export function resolveFlag(
  tool: string,
  targetTable: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  callerProjectKey?: string,
): PiActionFlag {
  if (tool === "writeFactCorrect") return "supersede";
  if (tool === "softDelete") return "delete";
  if (
    targetTable === "pi_note" && callerProjectKey !== undefined &&
    asText(after?.project_key ?? before?.project_key) !== callerProjectKey
  ) {
    return "cross_project";
  }
  return "normal";
}

/** 目标行 → 快照 JSON（列顺序固定，便于字符串比对）；行不存在返回 null。 */
export function snapshotRow(
  targetTable: string,
  row: Record<string, unknown> | null,
): string | null {
  const columns = TARGET_SNAPSHOT_COLUMNS[targetTable];
  if (!columns) throw new Error(`pi action log: unsupported target table ${targetTable}`);
  if (!row) return null;
  const snapshot: Record<string, unknown> = {};
  for (const column of columns) {
    const value = row[column];
    snapshot[column] = value == null ? null : value;
  }
  return JSON.stringify(snapshot);
}

/** 目标表当前行的快照 JSON；行不存在（含硬删）返回 null。 */
export async function readTargetSnapshot(
  db: PiDb,
  ownerUserId: string,
  targetTable: string,
  targetId: string,
): Promise<string | null> {
  const columns = TARGET_SNAPSHOT_COLUMNS[targetTable];
  if (!columns) throw new Error(`pi action log: unsupported target table ${targetTable}`);
  // d1scan:ignore 主键 id 点查（extra: owner_user_id 账号隔离前缀），单行。
  const row = await db.prepare(
    `SELECT ${columns.join(", ")} FROM ${targetTable} WHERE owner_user_id = ? AND id = ?`,
  ).bind(ownerUserId, targetId).first();
  return snapshotRow(targetTable, row);
}

/** 只生成 statement，不执行——写工具把它塞进同一 `db.batch`。
 *
 *  `guard` 用于「先认领、再落库」的场景（回滚 / 规则确认）：给定时改用
 *  `INSERT ... SELECT ... WHERE <guard>`，条件不成立就一行不写。 */
export function prepareActionLog(
  db: PiDb,
  entry: PiActionEntry,
  now: string = nowIso(),
  id: string = randomShortUUID(),
  guard?: {sql: string; binds: unknown[]},
): PiDbPreparedStatement {
  if (!TARGET_TABLES.includes(entry.targetTable)) {
    throw new Error(`pi action log: unsupported target table ${entry.targetTable}`);
  }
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

/** 单独落一行（cron 补写、人工动作、测试用）。 */
export async function writeActionLog(db: PiDb, entry: PiActionEntry): Promise<string> {
  const id = randomShortUUID();
  await prepareActionLog(db, entry, nowIso(), id).run();
  return id;
}

export interface PiActionLogQuery {
  flag?: string;
  source?: string;
  cursorWrittenAt?: string;
  cursorId?: string;
  limit?: number;
}

/** keyset 分页 `(written_at, id) DESC`，禁 OFFSET。
 *  d1scan:ignore 走 pi_action_log_owner (owner_user_id, written_at, id) 左前缀，最多 limit 行。 */
export async function listActionLogs(
  db: PiDb,
  ownerUserId: string,
  query: PiActionLogQuery = {},
): Promise<PiActionLog[]> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const clauses = ["owner_user_id = ?"];
  const binds: unknown[] = [ownerUserId];
  if (query.flag) {
    clauses.push("flag = ?");
    binds.push(query.flag);
  }
  if (query.source) {
    clauses.push("source = ?");
    binds.push(query.source);
  }
  if (query.cursorWrittenAt && query.cursorId) {
    clauses.push("(written_at < ? OR (written_at = ? AND id < ?))");
    binds.push(query.cursorWrittenAt, query.cursorWrittenAt, query.cursorId);
  }
  binds.push(limit);
  const result = await db.prepare(
    `SELECT * FROM pi_action_log WHERE ${clauses.join(" AND ")} ORDER BY written_at DESC, id DESC LIMIT ?`,
  ).bind(...binds).all();
  return (result.results ?? []).map(rowToActionLog);
}

export async function getActionLog(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiActionLog | null> {
  // d1scan:ignore 主键 id 点查，单行。
  const row = await db.prepare(
    "SELECT * FROM pi_action_log WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).first();
  return row ? rowToActionLog(row) : null;
}

export interface PiRollbackResult {
  id: string;
  rolledBackAt: string;
  /** true = 之前已经回滚过，本次只回放首次结果、没有再写库。 */
  replayed: boolean;
}

/**
 * 按审计日志 id 回滚一次自动写。
 *
 * 步骤：读日志 → 已回滚则回放 → 读目标行当前快照 → 与 `after_json` 比对（不等 409）
 * → 单 `db.batch` [认领 + 还原 + 新日志]。
 *
 * 认领与后续写靠「本次认领时间戳」子查询串在一起：并发第二次调用认领 0 行，
 * 还原与插日志的 `EXISTS` 也不成立，因此不会双写。
 */
export async function rollbackAction(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiRollbackResult> {
  const log = await getActionLog(db, ownerUserId, id);
  if (!log) throw new AppError(PI_ERRORS.notFound, 404);
  if (log.rolledBackAt) {
    return {id: log.id, rolledBackAt: log.rolledBackAt, replayed: true};
  }
  if (MULTI_ROW_ROLLBACK_TOOLS.has(log.tool)) {
    throw new AppError(PI_ERRORS.actionRollbackFailed, 409);
  }

  const columns = TARGET_SNAPSHOT_COLUMNS[log.targetTable];
  if (!columns) throw new AppError(PI_ERRORS.actionRollbackFailed, 409);

  const current = await readTargetSnapshot(db, ownerUserId, log.targetTable, log.targetId);
  if (current !== log.afterJson) {
    // 目标行在人工改过（或已被删/已被别的回滚还原）→ 拒绝覆盖。
    throw new AppError(PI_ERRORS.actionRollbackFailed, 409);
  }

  const now = nowIso();
  const claimGuard =
    "EXISTS (SELECT 1 FROM pi_action_log WHERE id = ? AND owner_user_id = ? AND rolled_back_at = ?)";

  // 认领必须排第一条：还原与插日志的 EXISTS 都在检查「本次认领写下的时间戳」，
  // 反过来（先还原后认领）会让守卫恒为假，还原一行都不生效。
  const statements: PiDbPreparedStatement[] = [
    db.prepare(
      "UPDATE pi_action_log SET rolled_back_at = ? WHERE owner_user_id = ? AND id = ? AND rolled_back_at IS NULL",
    ).bind(now, ownerUserId, log.id),
  ];

  if (log.beforeJson === null) {
    // before 为 null = 当初是新增，回滚 = 撤销新增（硬删；软删留着会挡唯一性回填）。
    statements.push(db.prepare(
      `DELETE FROM ${log.targetTable} WHERE owner_user_id = ? AND id = ? AND ${claimGuard}`,
    ).bind(ownerUserId, log.targetId, log.id, ownerUserId, now));
  } else {
    const before = JSON.parse(log.beforeJson) as Record<string, unknown>;
    const assignments = columns.map((column) => `${column} = ?`).join(", ");
    statements.push(db.prepare(
      `UPDATE ${log.targetTable} SET ${assignments} WHERE owner_user_id = ? AND id = ? AND ${claimGuard}`,
    ).bind(
      ...columns.map((column) => before[column] ?? null),
      ownerUserId,
      log.targetId,
      log.id,
      ownerUserId,
      now,
    ));
  }

  // 新日志的 flag=rollback、before/after 互换；EXISTS 用「本次认领时间戳」判定，
  // 保证只有本次认领成功才写这一行。
  statements.push(prepareActionLog(
    db,
    {
      ownerUserId,
      tool: log.tool,
      targetTable: log.targetTable,
      targetId: log.targetId,
      beforeJson: log.afterJson,
      afterJson: log.beforeJson,
      source: "user",
      flag: "rollback",
    },
    now,
    randomShortUUID(),
    {sql: claimGuard, binds: [log.id, ownerUserId, now]},
  ));

  const results = await db.batch(statements);
  if ((results[0]?.meta?.changes ?? 0) === 0) {
    // 并发已被别人认领：回放首次结果，不报错（幂等语义）。
    const fresh = await getActionLog(db, ownerUserId, log.id);
    if (fresh?.rolledBackAt) {
      return {id: fresh.id, rolledBackAt: fresh.rolledBackAt, replayed: true};
    }
    throw new AppError(PI_ERRORS.actionRollbackFailed, 409);
  }
  return {id: log.id, rolledBackAt: now, replayed: false};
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
