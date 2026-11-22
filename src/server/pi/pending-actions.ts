/**
 * 规则变更的人工确认闸门（ADR-0077 D3 的补偿机制 ②）。
 *
 * 只有 `proposeRuleChange` 一个工具走这条路：改 `pi_rule` 会影响后续所有定时行为，
 * 面大于单条记忆，所以不自动落库，先写 `pi_pending_action`，人确认后才写 `pi_rule`。
 *
 * 三条硬约束：
 * 1. **互斥**——同一目标规则已有未决 pending（`pending` 且未过期）时返回 409 `ruleConflict`，
 *    防多份待确认叠加。
 * 2. **版本比对**——`target_version`（epoch 秒）做数值快检，`payload.expected` 指纹做权威判定；
 *    「读之后被人改过」必然对不上，返回 409 `pendingActionVersion`，不静默覆盖。
 * 3. **exactly-once**——认领（`status='pending' AND expires_at > now`）与规则写入、
 *    审计日志、用量在同一 `db.batch`，且后三者 WHERE 里带「本次认领时间戳」子查询，
 *    重复调用只回放首次结果。
 *
 * TTL = `PI_PENDING_ACTION_TTL_MS`（14 天）；过期由 cron 置 `failed`。
 */

import {AppError} from "@/shared/errors";
import {randomShortUUID} from "@/shared/StringUtils";
import {
  PI_PENDING_ACTION_TTL_MS,
  PI_RULE_ACTION_TOOL,
  PI_RULE_KINDS,
  PI_RULE_PROPOSAL_OPS,
  type PiPendingAction,
  type PiPendingActionStatus,
  type PiRuleKind,
  type PiRuleProposal,
  type PiRuleProposalFields,
  type PiRuleProposalOp,
} from "@/shared/Pi";
import type {PiDb, PiDbPreparedStatement} from "./types";
import {asText, nullableText, nowIso, prepareUsage, toIso} from "./store";
import {PI_RULE_SNAPSHOT_COLUMNS, prepareActionLog, snapshotFullRow, snapshotRow} from "./action-log";
import {computeNextRun} from "@/shared/PiSchedule";
import {PI_ERRORS} from "./errors";

function rowToPendingAction(row: Record<string, unknown>): PiPendingAction {
  return {
    id: asText(row.id),
    conversationId: nullableText(row.conversation_id),
    tool: asText(row.tool),
    targetId: nullableText(row.target_id),
    targetVersion: Number(row.target_version ?? 0),
    payload: asText(row.payload),
    preview: asText(row.preview),
    status: asText(row.status) as PiPendingActionStatus,
    expiresAt: asText(row.expires_at),
    resolvedAt: nullableText(row.resolved_at),
    result: nullableText(row.result),
    createdAt: asText(row.created_at),
  };
}

/** `pi_rule.updated_at`（UTC 秒精度）→ epoch 秒；解析失败按 0，让比对必然失败。 */
export function ruleVersion(updatedAt: string | null): number {
  if (!updatedAt) return 0;
  const ms = Date.parse(`${updatedAt.replace(" ", "T")}Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

/** 规则行 → 可比快照字段（含 `updatedAt`，让它参与指纹）。 */
export function fieldsFromRuleRow(row: Record<string, unknown>): PiRuleProposalFields {
  return {
    name: asText(row.name),
    kind: asText(row.kind) as PiRuleKind,
    message: asText(row.message),
    scheduleSpec: asText(row.schedule_spec),
    timezone: asText(row.timezone),
    enabled: Number(row.enabled ?? 0) === 1,
    updatedAt: asText(row.updated_at),
  };
}

/**
 * 「规则当前行 = 提议者看到的那一版」的等值条件。
 *
 * 逐列比对（含 `updated_at` 版本），即工单要求的「payload.expected 指纹」，
 * 只是写在 SQL 里：与认领语句同事务求值，先读后写之间不再有窗口。
 */
function expectedRuleGuard(
  ownerUserId: string,
  ruleId: string,
  expected: PiRuleProposalFields,
): {sql: string; binds: unknown[]} {
  return {
    sql:
      "EXISTS (SELECT 1 FROM pi_rule WHERE owner_user_id = ? AND id = ? AND name IS ? AND kind IS ? " +
      "AND message IS ? AND schedule_spec IS ? AND timezone IS ? AND enabled IS ? AND updated_at IS ?)",
    binds: [
      ownerUserId,
      ruleId,
      expected.name,
      expected.kind,
      expected.message,
      expected.scheduleSpec,
      expected.timezone,
      expected.enabled ? 1 : 0,
      expected.updatedAt,
    ],
  };
}

function isProposalOp(value: unknown): value is PiRuleProposalOp {
  return typeof value === "string" &&
    (PI_RULE_PROPOSAL_OPS as readonly string[]).includes(value);
}

/**
 * 提议字段逐键校验。
 *
 * 载荷是**模型输出的工具入参**，不是可信输入：键名写错（比如把 `scheduleSpec` 写成
 * `schedule_spec`）必须在入口按 400 拒掉，否则会在 `computeNextRun` 里炸成 TypeError，
 * 变成 500。
 */
function validateFields(value: unknown): Omit<PiRuleProposalFields, "updatedAt"> {
  if (typeof value !== "object" || value === null) throw new AppError(PI_ERRORS.invalidInput, 400);
  const record = value as Record<string, unknown>;
  const {name, kind, message, scheduleSpec, timezone, enabled} = record;
  if (typeof name !== "string" || name.trim() === "") throw new AppError(PI_ERRORS.invalidInput, 400);
  if (typeof kind !== "string" || !(PI_RULE_KINDS as readonly string[]).includes(kind)) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  if (typeof message !== "string") throw new AppError(PI_ERRORS.invalidInput, 400);
  if (typeof scheduleSpec !== "string" || scheduleSpec.trim() === "") {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  if (typeof timezone !== "string" || timezone.trim() === "") {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  if (typeof enabled !== "boolean") throw new AppError(PI_ERRORS.invalidInput, 400);
  return {
    name,
    kind: kind as PiRuleKind,
    message,
    scheduleSpec,
    timezone,
    enabled,
  };
}

function validateExpected(value: unknown): PiRuleProposalFields {
  const fields = validateFields(value);
  const updatedAt = (value as Record<string, unknown>).updatedAt;
  if (typeof updatedAt !== "string" || updatedAt === "") {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  return {...fields, updatedAt};
}

/** 载荷校验：不收多余字段，op 与 fields/expected 的组合必须自洽。 */
export function parseRuleProposal(payload: string): PiRuleProposal {
  let raw: unknown;
  try {
    raw = JSON.parse(payload);
  } catch {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  if (typeof raw !== "object" || raw === null) throw new AppError(PI_ERRORS.invalidInput, 400);
  const record = raw as Record<string, unknown>;
  const op = record.op;
  if (!isProposalOp(op)) throw new AppError(PI_ERRORS.invalidInput, 400);
  return {
    op,
    fields: op === "delete" ? null : validateFields(record.fields),
    expected: op === "create" ? null : validateExpected(record.expected),
  };
}

// d1scan:ignore 主键 id 点查（owner_user_id 账号隔离前缀），单行。
async function readRuleRow(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<Record<string, unknown> | null> {
  return db.prepare(
    `SELECT ${PI_RULE_SNAPSHOT_COLUMNS.join(", ")}, updated_at FROM pi_rule WHERE owner_user_id = ? AND id = ?`,
  ).bind(ownerUserId, id).first();
}

export async function getPendingAction(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiPendingAction | null> {
  // d1scan:ignore 主键 id 点查，单行。
  const row = await db.prepare(
    "SELECT * FROM pi_pending_action WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).first();
  return row ? rowToPendingAction(row) : null;
}

/** d1scan:ignore 走 pi_pending_action_owner (owner_user_id, status) 左前缀，最多 limit 行。 */
export async function listPendingActions(
  db: PiDb,
  ownerUserId: string,
  query: {status?: string; limit?: number} = {},
): Promise<PiPendingAction[]> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const status = query.status ?? "pending";
  const result = await db.prepare(
    "SELECT * FROM pi_pending_action WHERE owner_user_id = ? AND status = ? ORDER BY created_at DESC, id DESC LIMIT ?",
  ).bind(ownerUserId, status, limit).all();
  return (result.results ?? []).map(rowToPendingAction);
}

export interface PiProposeRuleInput {
  tool: string;
  conversationId?: string | null;
  targetId?: string | null;
  proposal: PiRuleProposal;
  preview?: string;
}

/**
 * 提议一条规则变更（不写 `pi_rule`）。
 *
 * 目标规则已有未决 pending → 409 `ruleConflict`；`target_version` 取自提议者看到的
 * 那一版（`expected.updatedAt`），create 时取当前时间。
 */
export async function proposeRuleChange(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: PiProposeRuleInput,
): Promise<PiPendingAction> {
  if (input.tool !== PI_RULE_ACTION_TOOL) throw new AppError(PI_ERRORS.invalidInput, 400);
  const targetId = input.proposal.op === "create" ? null : (input.targetId ?? null);
  if (input.proposal.op !== "create" && !targetId) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }

  const now = nowIso();
  const expiresAt = toIso(new Date(Date.parse(`${now.replace(" ", "T")}Z`) + PI_PENDING_ACTION_TTL_MS));
  const targetVersion = ruleVersion(input.proposal.expected?.updatedAt ?? now);
  const payload = JSON.stringify(input.proposal);
  // 互斥条件写进 INSERT 自身：先查后插是两次往返，同目标并发提议会双双通过。
  // d1scan:ignore NOT EXISTS 走 pi_pending_action_owner (owner_user_id, status) 左前缀，未决行数 ≤1。
  const inserted = await db.prepare(
    "INSERT INTO pi_pending_action (id, owner_user_id, conversation_id, tool, target_id, target_version, payload, preview, status, expires_at, created_at, updated_at) " +
      "SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ? " +
      "WHERE NOT EXISTS (SELECT 1 FROM pi_pending_action WHERE owner_user_id = ? AND target_id IS ? AND status = 'pending' AND expires_at > ?)",
  ).bind(
    id, ownerUserId, input.conversationId ?? null, PI_RULE_ACTION_TOOL, targetId,
    targetVersion, payload, input.preview ?? "", expiresAt, now, now,
    ownerUserId, targetId, now,
  ).run();
  if ((inserted.meta?.changes ?? 0) === 0) {
    throw new AppError(PI_ERRORS.ruleConflict, 409);
  }
  return {
    id, conversationId: input.conversationId ?? null, tool: PI_RULE_ACTION_TOOL,
    targetId, targetVersion, payload, preview: input.preview ?? "", status: "pending",
    expiresAt, resolvedAt: null, result: null, createdAt: now,
  };
}

export interface PiConfirmResult {
  action: PiPendingAction;
  ruleId: string;
  /** true = 之前已确认过，本次只回放首次结果。 */
  replayed: boolean;
}

/**
 * 确认一条规则变更：单 `db.batch` 内 认领 + 写 `pi_rule` + 审计 + 用量。
 *
 * 已确认/已取消/已过期的一律不再写库：已确认回放 `result` 里的 ruleId，
 * 已过期抛 409 `pendingActionExpired`，已取消/失败抛 409 `pendingActionVersion`。
 */
export async function confirmPendingAction(
  db: PiDb,
  ownerUserId: string,
  id: string,
  ruleIdSeed: string = randomShortUUID(),
): Promise<PiConfirmResult> {
  const action = await getPendingAction(db, ownerUserId, id);
  if (!action) throw new AppError(PI_ERRORS.notFound, 404);

  if (action.status === "confirmed") {
    const first = action.result ? (JSON.parse(action.result) as {ruleId?: string}) : {};
    return {action, ruleId: first.ruleId ?? action.targetId ?? "", replayed: true};
  }
  if (action.status !== "pending") throw new AppError(PI_ERRORS.pendingActionVersion, 409);

  const now = nowIso();
  if (action.expiresAt <= now) {
    await db.prepare(
      "UPDATE pi_pending_action SET status = 'failed', resolved_at = ?, result = 'expired', updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'pending'",
    ).bind(now, now, ownerUserId, id).run();
    throw new AppError(PI_ERRORS.pendingActionExpired, 409);
  }

  const proposal = parseRuleProposal(action.payload);
  const ruleId = proposal.op === "create" ? ruleIdSeed : (action.targetId ?? "");
  if (!ruleId) throw new AppError(PI_ERRORS.invalidInput, 400);

  const current = proposal.op === "create"
    ? null
    : await readRuleRow(db, ownerUserId, ruleId);
  if (proposal.op !== "create" && !current) throw new AppError(PI_ERRORS.notFound, 404);

  const resultJson = JSON.stringify({ruleId, op: proposal.op, claim: randomShortUUID()});
  // 认领凭证 = 本次写入的 `result` 全串。带随机 `claim` 字段，同秒两次并发不会
  // 互相认成对方（`resolved_at` 只到秒，做不到区分）。
  const claimGuard =
    "EXISTS (SELECT 1 FROM pi_pending_action WHERE id = ? AND owner_user_id = ? AND result = ?)";
  const guard = {sql: claimGuard, binds: [id, ownerUserId, resultJson]};

  // 提议者看到的那一版必须仍是当前版本，比对与认领同一事务求值。
  let claimSql =
    "UPDATE pi_pending_action SET status = 'confirmed', resolved_at = ?, result = ?, updated_at = ? " +
    "WHERE owner_user_id = ? AND id = ? AND status = 'pending' AND expires_at > ?";
  const claimBinds: unknown[] = [now, resultJson, now, ownerUserId, id, now];
  if (proposal.expected) {
    const expected = expectedRuleGuard(ownerUserId, ruleId, proposal.expected);
    claimSql += ` AND ${expected.sql}`;
    claimBinds.push(...expected.binds);
  }

  const statements: PiDbPreparedStatement[] = [db.prepare(claimSql).bind(...claimBinds)];
  const beforeRow = current ? snapshotRow("pi_rule", current) : null;

  if (proposal.op === "delete") {
    // ADR-0080：确认删除 = 物理删除规则；执行记录一并清掉。`before_json` 存整行
    // （readRuleRow 只有快照列子集，这里单独取 SELECT *），供回滚按整行 INSERT 重建。
    const fullRow = await db.prepare(
      "SELECT * FROM pi_rule WHERE owner_user_id = ? AND id = ?",
    ).bind(ownerUserId, ruleId).first();
    statements.push(db.prepare(
      `DELETE FROM pi_rule_run WHERE rule_id = ? AND ${claimGuard}`,
    ).bind(ruleId, id, ownerUserId, resultJson));
    statements.push(db.prepare(
      `DELETE FROM pi_pending_action WHERE owner_user_id = ? AND target_id = ? AND id <> ? AND ${claimGuard}`,
    ).bind(ownerUserId, ruleId, id, id, ownerUserId, resultJson));
    statements.push(db.prepare(
      `DELETE FROM pi_rule WHERE owner_user_id = ? AND id = ? AND ${claimGuard}`,
    ).bind(ownerUserId, ruleId, id, ownerUserId, resultJson));
    statements.push(prepareActionLog(db, {
      ownerUserId,
      tool: PI_RULE_ACTION_TOOL,
      targetTable: "pi_rule",
      targetId: ruleId,
      beforeJson: snapshotFullRow(fullRow),
      afterJson: null,
      source: "user",
      flag: "delete",
    }, now, randomShortUUID(), guard));
  } else {
    const fields = proposal.fields;
    if (!fields) throw new AppError(PI_ERRORS.invalidInput, 400);
    const nextRunAt = computeNextRun(fields.scheduleSpec, fields.timezone, new Date());
    const enabled = fields.enabled ? 1 : 0;
    const nextRunText = nextRunAt ? toIso(nextRunAt) : null;
    if (proposal.op === "create") {
      statements.push(db.prepare(
        "INSERT INTO pi_rule (id, owner_user_id, name, kind, message, schedule_spec, timezone, enabled, next_run_at, run_count, created_at, updated_at) " +
          `SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ? WHERE ${claimGuard}`,
      ).bind(
        ruleId, ownerUserId, fields.name, fields.kind, fields.message,
        fields.scheduleSpec, fields.timezone, enabled, nextRunText, now, now,
        id, ownerUserId, resultJson,
      ));
    } else {
      statements.push(db.prepare(
        "UPDATE pi_rule SET name = ?, kind = ?, message = ?, schedule_spec = ?, timezone = ?, enabled = ?, next_run_at = ?, updated_at = ? " +
          `WHERE owner_user_id = ? AND id = ? AND ${claimGuard}`,
      ).bind(
        fields.name, fields.kind, fields.message, fields.scheduleSpec,
        fields.timezone, enabled, nextRunText, now,
        ownerUserId, ruleId, id, ownerUserId, resultJson,
      ));
    }
    statements.push(prepareActionLog(db, {
      ownerUserId,
      tool: PI_RULE_ACTION_TOOL,
      targetTable: "pi_rule",
      targetId: ruleId,
      beforeJson: beforeRow,
      afterJson: snapshotRow("pi_rule", {
        name: fields.name,
        kind: fields.kind,
        message: fields.message,
        schedule_spec: fields.scheduleSpec,
        timezone: fields.timezone,
        enabled,
        next_run_at: nextRunText,
      }),
      source: "user",
      flag: "normal",
    }, now, randomShortUUID(), guard));
  }

  statements.push(prepareUsage(db, ownerUserId, {toolCalls: 1}, {guard}));

  const results = await db.batch(statements);
  if ((results[0]?.meta?.changes ?? 0) === 0) {
    const fresh = await getPendingAction(db, ownerUserId, id);
    if (fresh?.status === "confirmed") {
      const first = fresh.result ? (JSON.parse(fresh.result) as {ruleId?: string}) : {};
      return {action: fresh, ruleId: first.ruleId ?? ruleId, replayed: true};
    }
    throw new AppError(PI_ERRORS.pendingActionVersion, 409);
  }

  return {
    action: {...action, status: "confirmed", resolvedAt: now, result: resultJson},
    ruleId,
    replayed: false,
  };
}

/** 取消：只动 pending 行，不写 `pi_rule`。重复调用回放首次结果。 */
export async function cancelPendingAction(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{action: PiPendingAction; replayed: boolean}> {
  const action = await getPendingAction(db, ownerUserId, id);
  if (!action) throw new AppError(PI_ERRORS.notFound, 404);
  if (action.status === "cancelled") return {action, replayed: true};
  if (action.status !== "pending") throw new AppError(PI_ERRORS.pendingActionVersion, 409);

  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_pending_action SET status = 'cancelled', resolved_at = ?, result = 'cancelled', updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'pending'",
  ).bind(now, now, ownerUserId, id).run();
  if ((result.meta?.changes ?? 0) === 0) {
    const fresh = await getPendingAction(db, ownerUserId, id);
    if (fresh?.status === "cancelled") return {action: fresh, replayed: true};
    throw new AppError(PI_ERRORS.pendingActionVersion, 409);
  }
  return {action: {...action, status: "cancelled", resolvedAt: now, result: "cancelled"}, replayed: false};
}

/**
 * 过期扫描（cron 每日）：`pending` 且 `expires_at <= now` → `failed`。
 * d1scan:ignore 走 pi_pending_action_status (status, expires_at) 区间，未决行数量级 ≤ 账号数。
 */
export async function expirePendingActions(db: PiDb, at: Date = new Date()): Promise<number> {
  const now = toIso(at);
  const result = await db.prepare(
    "UPDATE pi_pending_action SET status = 'failed', resolved_at = ?, result = 'expired', updated_at = ? WHERE status = 'pending' AND expires_at <= ?",
  ).bind(now, now, now).run();
  return result.meta?.changes ?? 0;
}
