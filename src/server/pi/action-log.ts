/**
 * 自动写的审计流水与回滚（ADR-0077 D3 的补偿机制 ①）。
 *
 * 三条硬约束：
 * 1. **不单独成事务**——5 个自动写工具调 `prepareActionLog()` 拿 prepared statement，
 *    和自己的业务写、`prepareUsage()` 一起塞进同一个 `db.batch`，任一步失败整批回滚，
 *    不留「写了目标表却无审计」的行。
 * 2. **回滚的比对与认领同事务**——目标行当前值必须等于 `after_json`，这个等值条件
 *    写进认领语句的 `WHERE`，不与认领分成两次往返；目标行被人改过时一行都写不进去。
 * 3. **exactly-once 靠随机令牌**——每次回滚生成一个随机 `claimId` 作为回滚日志行 id，
 *    后续认领与还原的 `EXISTS` 都检查这一行；不用 `rolled_back_at` 时间戳（只到秒，
 *    同秒两次并发会互相认成对方）。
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
import {asText, nullableText, nowIso} from "./store";
import {PI_ERRORS} from "./errors";

/**
 * 允许被审计与回滚的目标表 → 参与快照比对的列。
 *
 * 只收 5 个自动写工具会写的 4 张表。`before_json`/`after_json` 只含下列清单的列子集：
 * `updated_at` 不含在内（每次写都会变，含进去会让回滚永远对不上）。
 */
/**
 * `pi_rule` 参与快照比对与守卫查询的列清单（pending-actions 的 `readRuleRow` 复用同一份）。
 */
export const PI_RULE_SNAPSHOT_COLUMNS = [
  "name", "kind", "message", "schedule_spec", "timezone", "enabled", "next_run_at",
] as const;

const TARGET_SNAPSHOT_COLUMNS: Record<string, readonly string[]> = {
  pi_fact: ["content", "category", "source", "status", "superseded_by", "valid_from", "valid_until"],
  pi_note: ["title", "content", "project_key", "update_note"],
  pi_task: ["title", "description", "status", "priority", "due_at", "project_key", "completed_at"],
  pi_rule: PI_RULE_SNAPSHOT_COLUMNS,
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
 * 现在只可能产出 `normal` 与 `supersede`（同一条 `pi_fact` 由 active 转 historical）。
 *
 * 另两档不在这里：`delete` 由规则删除确认显式传入（见 `confirmPendingAction`）；
 * `cross_project` 需要「调用方当前项目」的上下文，而 `pi_session` 没有项目列、
 * 工具层拿不到，本票不产出（方案 §22 偏差记录），值留在枚举里供历史数据读。
 */
export function resolveFlag(tool: string): PiActionFlag {
  return tool === "writeFactCorrect" ? "supersede" : "normal";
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

/**
 * 整行快照（ADR-0080）：删除动作的 `before_json` 用它，保留建表所需全部列，
 * 回滚时按整行 INSERT 重建。普通写仍用 `snapshotRow` 的列白名单（便于等值比对）。
 */
export function snapshotFullRow(row: Record<string, unknown> | null): string | null {
  return row === null ? null : JSON.stringify(row);
}

/**
 * 「目标行当前值 = `after_json`」的等值条件。
 *
 * 条件与认领写在同一个事务里求值，读与写之间不再留窗口；`IS` 是 SQLite 的
 * null 安全等号，`null` 字段也能正确比对。
 */
function afterSnapshotGuard(
  columns: readonly string[],
  afterJson: string | null,
): {sql: string; binds: unknown[]} {
  const after = afterJson === null ? null : (JSON.parse(afterJson) as Record<string, unknown>);
  return {
    sql: columns.map((column) => `${column} IS ?`).join(" AND "),
    binds: columns.map((column) => after?.[column] ?? null),
  };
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
 * 单个 `db.batch` 三步：写回滚日志行（认领凭证）→ 认领原日志 → 还原目标行。
 *
 * - **认领令牌用随机 id**，不用 `rolled_back_at` 时间戳：时间戳只到秒，同秒两次
 *   并发会把对方的认领认成自己的，还原与审计各写两遍。
 * - **`after_json` 比对内联进第一步的守卫**，与认领在同一事务里求值：目标行在
 *   「读」与「写」之间被人改过时，第一步写不进任何行，后续两步跟着失效。
 * - 第一步 0 行 = 已被并发调用认领（回放首次结果）或目标行已变（409）。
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

  const now = nowIso();
  const claimId = randomShortUUID();
  const claimedBy = "EXISTS (SELECT 1 FROM pi_action_log WHERE id = ? AND owner_user_id = ?)";

  // 删除动作（ADR-0080）：行已被物理删除，回滚 = 按整行快照 INSERT 重建。
  if (log.flag === "delete" && log.beforeJson !== null) {
    return rollbackDeletedRow(db, log, ownerUserId, now, claimId, claimedBy);
  }

  const current = afterSnapshotGuard(columns, log.afterJson);

  const statements: PiDbPreparedStatement[] = [
    prepareActionLog(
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
      claimId,
      {
        sql:
          "EXISTS (SELECT 1 FROM pi_action_log WHERE id = ? AND owner_user_id = ? AND rolled_back_at IS NULL) " +
          `AND EXISTS (SELECT 1 FROM ${log.targetTable} WHERE owner_user_id = ? AND id = ? AND ${current.sql})`,
        binds: [log.id, ownerUserId, ownerUserId, log.targetId, ...current.binds],
      },
    ),
    db.prepare(
      "UPDATE pi_action_log SET rolled_back_at = ? WHERE owner_user_id = ? AND id = ? AND rolled_back_at IS NULL " +
        `AND ${claimedBy}`,
    ).bind(now, ownerUserId, log.id, claimId, ownerUserId),
  ];

  if (log.beforeJson === null) {
    // before 为 null = 当初是新增，回滚 = 撤销新增（硬删；留着会挡唯一性回填）。
    statements.push(db.prepare(
      `DELETE FROM ${log.targetTable} WHERE owner_user_id = ? AND id = ? AND ${claimedBy}`,
    ).bind(ownerUserId, log.targetId, claimId, ownerUserId));
  } else {
    const before = JSON.parse(log.beforeJson) as Record<string, unknown>;
    const assignments = columns.map((column) => `${column} = ?`).join(", ");
    statements.push(db.prepare(
      `UPDATE ${log.targetTable} SET ${assignments} WHERE owner_user_id = ? AND id = ? AND ${claimedBy}`,
    ).bind(
      ...columns.map((column) => before[column] ?? null),
      ownerUserId,
      log.targetId,
      claimId,
      ownerUserId,
    ));
  }

  const results = await db.batch(statements);
  if ((results[0]?.meta?.changes ?? 0) === 0) {
    const fresh = await getActionLog(db, ownerUserId, log.id);
    if (fresh?.rolledBackAt) {
      return {id: fresh.id, rolledBackAt: fresh.rolledBackAt, replayed: true};
    }
    // 目标行在提议之后被改过 / 已不存在 → 拒绝覆盖。
    throw new AppError(PI_ERRORS.actionRollbackFailed, 409);
  }
  return {id: log.id, rolledBackAt: now, replayed: false};
}

/**
 * 回滚一次物理删除：目标行已不存在，按 `before_json` 的整行快照 INSERT 重建。
 *
 * 守卫要求「目标行不存在」——若已有人重建了同 id 行，认领 0 行、返回 409，
 * 不覆盖现有数据。INSERT 走 `SELECT ... WHERE <claim>`，与认领同一事务求值。
 */
async function rollbackDeletedRow(
  db: PiDb,
  log: PiActionLog,
  ownerUserId: string,
  now: string,
  claimId: string,
  claimedBy: string,
): Promise<PiRollbackResult> {
  const before = JSON.parse(log.beforeJson as string) as Record<string, unknown>;
  const columns = Object.keys(before);
  // 旧数据里的删除快照是列白名单子集（不含 owner_user_id/created_at），无法重建整行。
  if (columns.length === 0 || !("owner_user_id" in before) || !("created_at" in before)) {
    throw new AppError(PI_ERRORS.actionRollbackFailed, 409);
  }
  const results = await db.batch([
    prepareActionLog(db, {
      ownerUserId,
      tool: log.tool,
      targetTable: log.targetTable,
      targetId: log.targetId,
      beforeJson: log.afterJson,
      afterJson: log.beforeJson,
      source: "user",
      flag: "rollback",
    }, now, claimId, {
      sql:
        "EXISTS (SELECT 1 FROM pi_action_log WHERE id = ? AND owner_user_id = ? AND rolled_back_at IS NULL) " +
        `AND NOT EXISTS (SELECT 1 FROM ${log.targetTable} WHERE owner_user_id = ? AND id = ?)`,
      binds: [log.id, ownerUserId, ownerUserId, log.targetId],
    }),
    db.prepare(
      "UPDATE pi_action_log SET rolled_back_at = ? WHERE owner_user_id = ? AND id = ? AND rolled_back_at IS NULL " +
        `AND ${claimedBy}`,
    ).bind(now, ownerUserId, log.id, claimId, ownerUserId),
    db.prepare(
      `INSERT INTO ${log.targetTable} (${columns.join(", ")}) ` +
        `SELECT ${columns.map(() => "?").join(", ")} WHERE ${claimedBy}`,
    ).bind(...columns.map((column) => before[column] ?? null), claimId, ownerUserId),
  ]);
  if ((results[0]?.meta?.changes ?? 0) === 0) {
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
