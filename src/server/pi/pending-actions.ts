/**
 * 人工确认闸门（ADR-0077 D3 的补偿机制 ② + ADR-0089 泛化到第二种 tool）。
 *
 * 两种工具走这条路，都不自动落库，先写 `pi_pending_action`，人确认后才写目标表：
 * - `proposeRuleChange`（ADR-0077）：改 `pi_rule` 会影响后续所有定时行为，
 *   面大于单条记忆，先提议后确认。
 * - `proposeTaskComplete`（ADR-0089）：执行器无人监督跑，干完活只能「提议」把
 *   目标任务标 done，人确认才真正写 `pi_task`。这是无人监督 cron 写库的安全闸。
 *
 * 三条硬约束（两 tool 共用）：
 * 1. **互斥**——同一目标已有未决 pending（`pending` 且未过期）时返回 409 `ruleConflict`，
 *    防多份待确认叠加。
 * 2. **版本比对**——`target_version`（epoch 秒）做数值快检，`payload.expected` 指纹做权威判定；
 *    「读之后被人改过」必然对不上，返回 409 `pendingActionVersion`，不静默覆盖。
 * 3. **exactly-once**——认领（`status='pending' AND expires_at > now`）与目标写入、
 *    审计日志、用量在同一 `db.batch`，且后三者 WHERE 里带「本次认领时间戳」子查询，
 *    重复调用只回放首次结果。
 *
 * confirm 按 `pi_pending_action.tool` 路由：规则提议写 `pi_rule`，任务完成提议标 `pi_task` done。
 *
 * TTL = `PI_PENDING_ACTION_TTL_MS`（14 天）；过期由 cron 置 `failed`。
 */

import {AppError} from "@/shared/errors";
import {toEpochMs} from "@/shared/DateTime";
import {randomShortUUID} from "@/shared/StringUtils";
import {
  PI_PENDING_ACTION_TTL_MS,
  PI_RULE_ACTION_TOOL,
  PI_RULE_KINDS,
  PI_RULE_PROPOSAL_OPS,
  PI_TASK_COMPLETE_TOOL,
  type PiPendingAction,
  type PiPendingActionStatus,
  type PiRuleKind,
  type PiRuleProposal,
  type PiRuleProposalFields,
  type PiRuleProposalOp,
  type PiTaskCompleteProposal,
  type PiTaskStatus,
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
  const ms = toEpochMs(updatedAt);
  return ms === null ? 0 : Math.floor(ms / 1000);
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

// ── 任务完成提议（ADR-0089）────────────────────────────────────

/** `pi_task.updated_at`（UTC 秒精度）→ epoch 秒；解析失败按 0，让比对必然失败。 */
export function taskVersion(updatedAt: string | null): number {
  const ms = toEpochMs(updatedAt);
  return ms === null ? 0 : Math.floor(ms / 1000);
}

/** `nowIso()` 的 UTC 文本往后推 TTL。解析不出时间是存储契约被破坏，直接抛。 */
function expiresAfter(now: string, ttlMs: number): string {
  const ms = toEpochMs(now);
  if (ms === null) throw new Error(`unparsable now: ${now}`);
  return toIso(new Date(ms + ttlMs));
}

/**
 * 校验任务完成提议载荷（模型/执行器输出的工具入参，不可信）。
 * Phase 1 只有 `op: "complete"` 一种；expected 带提议者看到的状态与完成时间做指纹。
 */
export function parseTaskCompleteProposal(payload: string): PiTaskCompleteProposal {
  let raw: unknown;
  try {
    raw = JSON.parse(payload);
  } catch {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  if (typeof raw !== "object" || raw === null) throw new AppError(PI_ERRORS.invalidInput, 400);
  const record = raw as Record<string, unknown>;
  if (record.op !== "complete") throw new AppError(PI_ERRORS.invalidInput, 400);
  const expected = record.expected;
  if (typeof expected !== "object" || expected === null) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const exp = expected as Record<string, unknown>;
  const status = exp.status;
  const completedAt = exp.completedAt;
  if (status !== "todo" && status !== "in_progress" && status !== "done") {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  if (completedAt !== null && typeof completedAt !== "string") {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  return {op: "complete", expected: {status, completedAt}};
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
  const expiresAt = expiresAfter(now, PI_PENDING_ACTION_TTL_MS);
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

export interface PiProposeTaskCompleteInput {
  conversationId?: string | null;
  /** 目标任务 id。 */
  targetId: string;
  /** 提议者看到的目标任务状态与完成时间，做 confirm 指纹。 */
  expected: {status: PiTaskStatus; completedAt: string | null};
  preview?: string;
}

/**
 * 提议把目标任务标 done（不写 `pi_task`，ADR-0089）。
 *
 * 执行器无人监督跑，干完活只能提议；人确认才真正标 done。目标已有未决 pending
 * → 409 `ruleConflict`。`target_version` 取提议者看到的那一版 `updatedAt`。
 */
export async function proposeTaskComplete(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: PiProposeTaskCompleteInput,
): Promise<PiPendingAction> {
  const now = nowIso();
  const expiresAt = expiresAfter(now, PI_PENDING_ACTION_TTL_MS);
  const payload = JSON.stringify({
    op: "complete",
    expected: input.expected,
  } satisfies PiTaskCompleteProposal);
  // 互斥条件写进 INSERT 自身：同一目标任务已有未决提议则不再叠加。
  // d1scan:ignore NOT EXISTS 走 pi_pending_action_owner (owner_user_id, status) 左前缀，未决行数 ≤1。
  const inserted = await db.prepare(
    "INSERT INTO pi_pending_action (id, owner_user_id, conversation_id, tool, target_id, target_version, payload, preview, status, expires_at, created_at, updated_at) " +
      "SELECT ?, ?, ?, ?, ?, 0, ?, ?, 'pending', ?, ?, ? " +
      "WHERE NOT EXISTS (SELECT 1 FROM pi_pending_action WHERE owner_user_id = ? AND target_id IS ? AND status = 'pending' AND expires_at > ?)",
  ).bind(
    id, ownerUserId, input.conversationId ?? null, PI_TASK_COMPLETE_TOOL, input.targetId,
    payload, input.preview ?? "", expiresAt, now, now,
    ownerUserId, input.targetId, now,
  ).run();
  if ((inserted.meta?.changes ?? 0) === 0) {
    throw new AppError(PI_ERRORS.ruleConflict, 409);
  }
  return {
    id, conversationId: input.conversationId ?? null, tool: PI_TASK_COMPLETE_TOOL,
    targetId: input.targetId, targetVersion: 0, payload, preview: input.preview ?? "",
    status: "pending", expiresAt, resolvedAt: null, result: null, createdAt: now,
  };
}

/**
 * 目标任务上是否已有未决的完成提议（互斥查询的只读版，ADR-0090 G1-b 闸门用）。
 *
 * 有待确认的提议意味着「活已经干完、等人点头」，执行器本轮再跑一遍只会：
 * ① 白烧一次 AI 工具循环；② agent 再次 `proposeTaskComplete` 撞互斥 409，
 * 把整轮 run 记成 failed。所以到点先查这一条，命中就跳过。
 */
export async function hasPendingTaskComplete(
  db: PiDb,
  ownerUserId: string,
  targetId: string,
  now: Date,
): Promise<boolean> {
  // d1scan:ignore NOT EXISTS 走 pi_pending_action_owner (owner_user_id, status) 左前缀，未决行数 ≤1。
  const row = await db.prepare(
    "SELECT 1 AS hit FROM pi_pending_action WHERE owner_user_id = ? AND target_id IS ? " +
      "AND tool = ? AND status = 'pending' AND expires_at > ? LIMIT 1",
  ).bind(ownerUserId, targetId, PI_TASK_COMPLETE_TOOL, toIso(now)).first();
  return row !== null && row !== undefined;
}

export interface PiConfirmResult {
  action: PiPendingAction;
  ruleId: string;
  /** true = 之前已确认过，本次只回放首次结果。 */
  replayed: boolean;
}

/**
 * 确认一条待确认动作（ADR-0077 规则变更 + ADR-0089 任务完成，按 `tool` 路由）：
 * 单 `db.batch` 内 认领 + 写目标表 + 审计 + 用量。
 *
 * 已确认/已取消/已过期的一律不再写库：已确认回放 `result`，已过期抛 409
 * `pendingActionExpired`，已取消/失败抛 409 `pendingActionVersion`。
 */
export async function confirmPendingAction(
  db: PiDb,
  ownerUserId: string,
  id: string,
  ruleIdSeed: string = randomShortUUID(),
): Promise<PiConfirmResult> {
  const action = await getPendingAction(db, ownerUserId, id);
  if (!action) throw new AppError(PI_ERRORS.notFound, 404);

  // 按 tool 路由：任务完成提议走标 done 分支，其余走规则变更分支。
  if (action.tool === PI_TASK_COMPLETE_TOOL) {
    return confirmTaskComplete(db, ownerUserId, action);
  }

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

/**
 * 确认任务完成提议（ADR-0089）：单 `db.batch` 内 认领 + 标 `pi_task` done + 审计 + 用量。
 *
 * payload.expected 指纹（提议者看到的状态 + completed_at）写进认领 WHERE，与认领同事务
 * 求值——「提议之后任务被人改过」必然对不上，抛 409 `pendingActionVersion`，不静默覆盖。
 * 标 done 走 `status='done' AND completed_at IS NULL` 双条件：幂等且不覆盖首次完成时间。
 * 审计 `source='user'`（人确认），区别于执行器提议（`rule`），可追溯「规则提议、人确认」。
 */
async function confirmTaskComplete(
  db: PiDb,
  ownerUserId: string,
  action: PiPendingAction,
): Promise<PiConfirmResult> {
  const id = action.id;
  const taskId = action.targetId ?? "";
  if (!taskId) throw new AppError(PI_ERRORS.invalidInput, 400);

  if (action.status === "confirmed") {
    return {action, ruleId: taskId, replayed: true};
  }
  if (action.status !== "pending") throw new AppError(PI_ERRORS.pendingActionVersion, 409);

  const now = nowIso();
  if (action.expiresAt <= now) {
    await db.prepare(
      "UPDATE pi_pending_action SET status = 'failed', resolved_at = ?, result = 'expired', updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'pending'",
    ).bind(now, now, ownerUserId, id).run();
    throw new AppError(PI_ERRORS.pendingActionExpired, 409);
  }

  const proposal = parseTaskCompleteProposal(action.payload);
  // d1scan:ignore 主键 id 点查，单行。
  const fullRow = await db.prepare(
    "SELECT * FROM pi_task WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, taskId).first();
  if (!fullRow) throw new AppError(PI_ERRORS.notFound, 404);

  const resultJson = JSON.stringify({taskId, op: "complete", claim: randomShortUUID()});
  const claimGuard =
    "EXISTS (SELECT 1 FROM pi_pending_action WHERE id = ? AND owner_user_id = ? AND result = ?)";
  const guard = {sql: claimGuard, binds: [id, ownerUserId, resultJson]};

  // 提议者看到的那一版必须仍是当前版本（状态 + 完成时间逐列比对），与认领同事务求值。
  let claimSql =
    "UPDATE pi_pending_action SET status = 'confirmed', resolved_at = ?, result = ?, updated_at = ? " +
    "WHERE owner_user_id = ? AND id = ? AND status = 'pending' AND expires_at > ?" +
    " AND EXISTS (SELECT 1 FROM pi_task WHERE owner_user_id = ? AND id = ? AND status IS ? AND completed_at IS ?)";
  const claimBinds: unknown[] = [
    now, resultJson, now, ownerUserId, id, now,
    ownerUserId, taskId, proposal.expected.status, proposal.expected.completedAt,
  ];

  const statements: PiDbPreparedStatement[] = [db.prepare(claimSql).bind(...claimBinds)];
  // 标 done：completed_at IS NULL 保证幂等且不覆盖首次完成时间；认领凭证串联防并发。
  statements.push(db.prepare(
    "UPDATE pi_task SET status = 'done', completed_at = ?, updated_at = ? " +
      `WHERE owner_user_id = ? AND id = ? AND completed_at IS NULL AND ${claimGuard}`,
  ).bind(now, now, ownerUserId, taskId, id, ownerUserId, resultJson));
  statements.push(prepareActionLog(db, {
    ownerUserId,
    tool: PI_TASK_COMPLETE_TOOL,
    targetTable: "pi_task",
    targetId: taskId,
    beforeJson: snapshotFullRow(fullRow),
    afterJson: snapshotRow("pi_task", {
      status: "done",
      completed_at: now,
    }),
    source: "user",
    flag: "normal",
  }, now, randomShortUUID(), guard));
  statements.push(prepareUsage(db, ownerUserId, {toolCalls: 1}, {guard}));

  const results = await db.batch(statements);
  if ((results[0]?.meta?.changes ?? 0) === 0) {
    const fresh = await getPendingAction(db, ownerUserId, id);
    if (fresh?.status === "confirmed") {
      return {action: fresh, ruleId: taskId, replayed: true};
    }
    throw new AppError(PI_ERRORS.pendingActionVersion, 409);
  }

  return {
    action: {...action, status: "confirmed", resolvedAt: now, result: resultJson},
    ruleId: taskId,
    replayed: false,
  };
}

/** 取消：只动 pending 行，不写目标表。重复调用回放首次结果。 */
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
