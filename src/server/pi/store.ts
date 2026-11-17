/**
 * 独立「Pi 助手」模块（ADR-0077）的 D1 纯读写层。
 *
 * 只碰 `pi_*` 表，不 import env；DO 内的 transcript/inbox/tasks 由 Pi Durable
 * 自己的 SQLite 承载，两库物理隔离、互不 join（ADR-0077 D1）。
 * 所有查询必带 `owner_user_id = ?`（账号隔离，安全边界 §11）。
 * 时间只用 nowIso()（UTC 秒精度），不混 CURRENT_TIMESTAMP。
 */

import type {
  PiAiProvider,
  PiDb,
  PiDbPreparedStatement,
  PiFact,
  PiFactReview,
  PiNote,
  PiRule,
  PiRuleRun,
  PiSessionAdmin,
  PiSessionInput,
  PiTask,
  PiUsageDay,
} from "./types";
import type {PiAiApiType, PiFactReviewAction, PiFactStatus, PiRuleKind} from "@/shared/Pi";
import {
  PI_DO_NAME_PREFIX,
  PI_FACT_CONTENT_MAX,
  PI_MEMORY_MAX_FACTS,
  PI_NOTE_CONTENT_MAX,
  PI_RULE_RUN_KEEP,
} from "@/shared/Pi";
import {PI_FACT_FTS_TABLE, PI_NOTE_FTS_TABLE, toFtsPhrase} from "@/shared/ItemSearchSql";

/** 行解码共用的两个取值函数：`action-log` / `pending-actions` 也 import 这里。 */
export function asText(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export function nullableText(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value);
  return s === "" ? null : s;
}

/** 全模块唯一的写库时间格式：`YYYY-MM-DD HH:MM:SS`（UTC 秒精度）。
 *  scheduling / pending-actions / handlers 都 import 这里，不各自再写一份。 */
export function toIso(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

export function nowIso(): string {
  return toIso(new Date());
}

function rowToSession(row: Record<string, unknown>): PiSessionAdmin {
  return {
    id: asText(row.id),
    doName: asText(row.do_name),
    title: asText(row.title),
    modelId: nullableText(row.model_id),
    lastOperationId: nullableText(row.last_operation_id),
    deleting: Number(row.deleting ?? 0) === 1,
    transcriptEpoch: Number(row.transcript_epoch ?? 0),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  };
}

/** 会话列表：按 updated_at DESC, id DESC keyset（禁 OFFSET）。
 *  d1scan:ignore 走 pi_session_owner (owner_user_id, deleted_at, updated_at, id) 前缀索引，点查账号行，无大表全扫。 */
export async function loadPiSessions(
  db: PiDb,
  ownerUserId: string,
  limit = 50,
  cursor?: {updatedAt: string; id: string},
): Promise<PiSessionAdmin[]> {
  const sql = cursor
    ? "SELECT * FROM pi_session WHERE owner_user_id = ? AND deleted_at IS NULL AND (updated_at, id) < (?, ?) ORDER BY updated_at DESC, id DESC LIMIT ?"
    : "SELECT * FROM pi_session WHERE owner_user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC, id DESC LIMIT ?";
  const result = cursor
    ? await db.prepare(sql).bind(ownerUserId, cursor.updatedAt, cursor.id, limit).all()
    : await db.prepare(sql).bind(ownerUserId, limit).all();
  return (result.results ?? []).map(rowToSession);
}

/** 单行读（owner + 主键点查）。
 *  d1scan:ignore id 是 PRIMARY KEY，点查走 rowid 索引，扫 1 行。 */
export async function getPiSession(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiSessionAdmin | null> {
  const row = await db.prepare(
    "SELECT * FROM pi_session WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).first();
  return row ? rowToSession(row) : null;
}

/** 按 do_name 读（DO 路由用；UNIQUE 索引点查）。
 *  d1scan:ignore do_name 是 UNIQUE 索引，等值点查扫 1 行。 */
export async function getPiSessionByDoName(
  db: PiDb,
  ownerUserId: string,
  doName: string,
): Promise<PiSessionAdmin | null> {
  const row = await db.prepare(
    "SELECT * FROM pi_session WHERE owner_user_id = ? AND do_name = ?",
  ).bind(ownerUserId, doName).first();
  return row ? rowToSession(row) : null;
}

/** 新建。id 由 handler 生成；do_name = PI_DO_NAME_PREFIX + id。 */
export async function createPiSession(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: PiSessionInput,
  transcriptEpoch: number,
  modelId: string | null,
): Promise<PiSessionAdmin> {
  const now = nowIso();
  const doName = `${PI_DO_NAME_PREFIX}${id}`;
  await db.prepare(
    "INSERT INTO pi_session (id, owner_user_id, title, do_name, model_id, deleting, transcript_epoch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)",
  ).bind(id, ownerUserId, input.title ?? "", doName, modelId, transcriptEpoch, now, now).run();
  return {
    id, doName, title: input.title ?? "", modelId, lastOperationId: null,
    deleting: false, transcriptEpoch, createdAt: now, updatedAt: now,
  };
}

/** 合并式更新（禁 spread）：只更新显式传入的字段。 */
export async function updatePiSession(
  db: PiDb,
  ownerUserId: string,
  id: string,
  patch: PiSessionInput,
): Promise<PiSessionAdmin | null> {
  const current = await getPiSession(db, ownerUserId, id);
  if (!current) return null;
  const title = patch.title === undefined ? current.title : patch.title;
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_session SET title = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
  ).bind(title, now, ownerUserId, id).run();
  return {...current, title, updatedAt: now};
}

export async function softDeletePiSession(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_session SET deleted_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(now, now, ownerUserId, id).run();
  // 判命中行数：success 只表示语句执行成功、恒为 true，判 success 会让
  // 「会话不存在 / 已软删」也返回 200（handlers 用 false 判 404）。
  return (result.meta?.changes ?? 0) > 0;
}

export async function purgePiSession(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const result = await db.prepare(
    "DELETE FROM pi_session WHERE owner_user_id = ? AND id = ? AND deleted_at IS NOT NULL",
  ).bind(ownerUserId, id).run();
  // 同上：未软删 / 不存在时命中 0 行，handler 据此抛 purgeNeedsDelete 409。
  return (result.meta?.changes ?? 0) > 0;
}

export async function touchPiSessionOperation(
  db: PiDb,
  ownerUserId: string,
  id: string,
  operationId: string,
  modelId?: string | null,
): Promise<void> {
  const now = nowIso();
  if (modelId !== undefined) {
    await db.prepare(
      "UPDATE pi_session SET last_operation_id = ?, model_id = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
    ).bind(operationId, modelId, now, ownerUserId, id).run();
  } else {
    await db.prepare(
      "UPDATE pi_session SET last_operation_id = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
    ).bind(operationId, now, ownerUserId, id).run();
  }
}

export async function markDeleting(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const result = await db.prepare(
    "UPDATE pi_session SET deleting = 1 WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).run();
  // 判命中行数：会话不存在时 handler 要抛 404，不能当成「标记成功」继续物删。
  return (result.meta?.changes ?? 0) > 0;
}

export async function clearDeleting(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<void> {
  await db.prepare(
    "UPDATE pi_session SET deleting = 0 WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).run();
}

// ── 记忆：事实（pi_fact）──────────────────────────────────────

export function rowToFact(row: Record<string, unknown>): PiFact {
  const status = asText(row.status);
  return {
    id: asText(row.id),
    content: asText(row.content),
    category: asText(row.category),
    source: asText(row.source),
    status: status === "historical" || status === "uncertain" ? status : "active",
    supersededBy: nullableText(row.superseded_by),
    validFrom: nullableText(row.valid_from),
    validUntil: nullableText(row.valid_until),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  };
}

/** 事实列表：默认只取 active（退役/待确认的进评审视图）。
 *  d1scan:ignore 走 pi_fact_owner (owner_user_id, status, updated_at, id) 左前缀，keyset 每页 1 次索引区间扫。 */
export async function listFacts(
  db: PiDb,
  ownerUserId: string,
  options: {status?: PiFactStatus; limit?: number; cursor?: {updatedAt: string; id: string}} = {},
): Promise<PiFact[]> {
  const limit = options.limit ?? 50;
  const status = options.status ?? "active";
  const sql = options.cursor
    ? "SELECT * FROM pi_fact WHERE owner_user_id = ? AND status = ? AND deleted_at IS NULL AND (updated_at, id) < (?, ?) ORDER BY updated_at DESC, id DESC LIMIT ?"
    : "SELECT * FROM pi_fact WHERE owner_user_id = ? AND status = ? AND deleted_at IS NULL ORDER BY updated_at DESC, id DESC LIMIT ?";
  const result = options.cursor
    ? await db.prepare(sql).bind(ownerUserId, status, options.cursor.updatedAt, options.cursor.id, limit).all()
    : await db.prepare(sql).bind(ownerUserId, status, limit).all();
  return (result.results ?? []).map(rowToFact);
}

/** d1scan:ignore id 是 PRIMARY KEY，点查扫 1 行。 */
export async function getFact(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiFact | null> {
  const row = await db.prepare(
    "SELECT * FROM pi_fact WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(ownerUserId, id).first();
  return row ? rowToFact(row) : null;
}

export async function createFact(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: {content: string; category?: string; source?: string; status?: PiFactStatus; validFrom?: string},
): Promise<PiFact> {
  const now = nowIso();
  const status: PiFactStatus = input.status ?? "active";
  await db.prepare(
    "INSERT INTO pi_fact (id, owner_user_id, content, category, source, status, valid_from, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    id, ownerUserId, input.content, input.category ?? "", input.source ?? "",
    status, input.validFrom ?? now, now, now,
  ).run();
  return {
    id, content: input.content, category: input.category ?? "",
    source: input.source ?? "", status, supersededBy: null,
    validFrom: input.validFrom ?? now, validUntil: null, createdAt: now, updatedAt: now,
  };
}

export async function updateFact(
  db: PiDb,
  ownerUserId: string,
  id: string,
  patch: {content?: string; category?: string; source?: string; status?: PiFactStatus},
): Promise<PiFact | null> {
  const current = await getFact(db, ownerUserId, id);
  if (!current) return null;
  const content = patch.content === undefined ? current.content : patch.content;
  const category = patch.category === undefined ? current.category : patch.category;
  const source = patch.source === undefined ? current.source : patch.source;
  const status = patch.status === undefined ? current.status : patch.status;
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_fact SET content = ?, category = ?, source = ?, status = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
  ).bind(content, category, source, status, now, ownerUserId, id).run();
  return {...current, content, category, source, status, updatedAt: now};
}

/**
 * 纠错：单 batch 内「新建 active 行 + 旧行转 historical」。
 *
 * 旧行条件含 `status = 'active'`：并发两次纠错时第二次 0 行命中，返回
 * `superseded:false`，由 handler 决定是否 409（不静默产生两条 historical 指向同一新行）。
 */
export async function correctFact(
  db: PiDb,
  ownerUserId: string,
  newId: string,
  factId: string,
  content: string,
  category?: string,
): Promise<{fact: PiFact; superseded: boolean}> {
  const now = nowIso();
  const results = await db.batch([
    db.prepare(
      "INSERT INTO pi_fact (id, owner_user_id, content, category, source, status, valid_from, created_at, updated_at) VALUES (?, ?, ?, ?, 'correction', 'active', ?, ?, ?)",
    ).bind(newId, ownerUserId, content, category ?? "", now, now, now),
    db.prepare(
      "UPDATE pi_fact SET status = 'historical', superseded_by = ?, valid_until = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active' AND deleted_at IS NULL",
    ).bind(newId, now, now, ownerUserId, factId),
  ]);
  const superseded = (results[1]?.meta?.changes ?? 0) > 0;
  return {
    fact: {
      id: newId, content, category: category ?? "", source: "correction",
      status: "active", supersededBy: null, validFrom: now, validUntil: null,
      createdAt: now, updatedAt: now,
    },
    superseded,
  };
}

/** 仅退役（不新建）：评审判定「采纳对方事实」时用。 */
export async function supersedeFact(
  db: PiDb,
  ownerUserId: string,
  factId: string,
  supersededBy: string,
): Promise<boolean> {
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_fact SET status = 'historical', superseded_by = ?, valid_until = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active' AND deleted_at IS NULL",
  ).bind(supersededBy, now, now, ownerUserId, factId).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** 软删事实：只标 deleted_at，评审链仍可追溯该 id。 */
export async function softDeleteFact(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_fact SET deleted_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(now, now, ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

// ── 记忆：冲突评审（pi_fact_review）──────────────────────────

function rowToFactReview(row: Record<string, unknown>): PiFactReview {
  const relationship = asText(row.relationship);
  return {
    id: asText(row.id),
    factId: asText(row.fact_id),
    otherId: asText(row.other_id),
    relationship: relationship === "contradiction" || relationship === "possible_update" ||
      relationship === "supersedes" || relationship === "refines"
      ? relationship
      : "possible_update",
    reason: asText(row.reason),
    resolvedAt: nullableText(row.resolved_at),
    createdAt: asText(row.created_at),
  };
}

/** 评审列表：默认只取未处理（`resolved_at IS NULL`）。
 *  d1scan:ignore 走 pi_fact_review_owner (owner_user_id, resolved_at, created_at) 左前缀。 */
export async function listFactReviews(
  db: PiDb,
  ownerUserId: string,
  options: {includeResolved?: boolean; limit?: number} = {},
): Promise<PiFactReview[]> {
  const limit = options.limit ?? 50;
  const sql = options.includeResolved
    ? "SELECT * FROM pi_fact_review WHERE owner_user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?"
    : "SELECT * FROM pi_fact_review WHERE owner_user_id = ? AND resolved_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?";
  const result = await db.prepare(sql).bind(ownerUserId, limit).all();
  return (result.results ?? []).map(rowToFactReview);
}

export async function createFactReview(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: {factId: string; otherId: string; relationship: PiFactReview["relationship"]; reason?: string},
): Promise<PiFactReview> {
  const now = nowIso();
  await db.prepare(
    "INSERT INTO pi_fact_review (id, owner_user_id, fact_id, other_id, relationship, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(id, ownerUserId, input.factId, input.otherId, input.relationship, input.reason ?? "", now, now).run();
  return {
    id, factId: input.factId, otherId: input.otherId,
    relationship: input.relationship, reason: input.reason ?? "",
    resolvedAt: null, createdAt: now,
  };
}

/**
 * 处理评审：单 batch 置 `resolved_at`，exactly-once（`resolved_at IS NULL` 保证
 * 重复处理 0 行命中返回 null）。四动作的落库语义（方案 §6 / §11）：
 * - `replace`：fact 转 historical 并指向 other；
 * - `discard`：other 软删，fact 保持 active；
 * - `merge`：other 正文并入 fact（拼串截断到 2000），other 转 historical 指回 fact；
 * - `keep_both`：只关闭评审，两侧都保持 active。
 *
 * 除 `keep_both` 外每条都是 2 条语句同一 batch，要么都生效要么都不生效。
 */
export async function resolveFactReview(
  db: PiDb,
  ownerUserId: string,
  reviewId: string,
  action: PiFactReviewAction,
): Promise<PiFactReview | null> {
  const current = await db.prepare(
    "SELECT * FROM pi_fact_review WHERE owner_user_id = ? AND id = ? AND resolved_at IS NULL",
  ).bind(ownerUserId, reviewId).first();
  if (!current) return null;
  const review = rowToFactReview(current);
  const now = nowIso();
  // merge 的拼串内容读在 batch 之外：按 §23.2「比对内联进认领语句」，把
  // 「两行 content 未被并发改过」做成认领 UPDATE 的 EXISTS 条件——并发改动时
  // 认领 0 行、整批不写、返回 null 让调用方重读重试；其余动作只依赖 status，
  // 无此窗口。
  let claimSql =
    "UPDATE pi_fact_review SET resolved_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND resolved_at IS NULL";
  const claimBinds: unknown[] = [now, now, ownerUserId, reviewId];
  let mergedSource: {fact: string; other: string} | null = null;
  if (action === "merge") {
    const factRow = await db.prepare(
      "SELECT content FROM pi_fact WHERE owner_user_id = ? AND id = ? AND status = 'active' AND deleted_at IS NULL",
    ).bind(ownerUserId, review.factId).first() as {content: unknown} | null;
    const otherRow = await db.prepare(
      "SELECT content FROM pi_fact WHERE owner_user_id = ? AND id = ? AND status = 'active' AND deleted_at IS NULL",
    ).bind(ownerUserId, review.otherId).first() as {content: unknown} | null;
    if (!factRow || !otherRow) return null;
    mergedSource = {fact: asText(factRow.content), other: asText(otherRow.content)};
    claimSql +=
      " AND EXISTS (SELECT 1 FROM pi_fact WHERE owner_user_id = ? AND id = ? AND content IS ? AND status = 'active' AND deleted_at IS NULL)" +
      " AND EXISTS (SELECT 1 FROM pi_fact WHERE owner_user_id = ? AND id = ? AND content IS ? AND status = 'active' AND deleted_at IS NULL)";
    claimBinds.push(
      ownerUserId, review.factId, mergedSource.fact,
      ownerUserId, review.otherId, mergedSource.other,
    );
  }
  const resolveReview = db.prepare(claimSql).bind(...claimBinds);
  const statements: PiDbPreparedStatement[] = [resolveReview];

  if (action === "replace") {
    statements.push(
      db.prepare(
        "UPDATE pi_fact SET status = 'historical', superseded_by = ?, valid_until = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active' AND deleted_at IS NULL",
      ).bind(review.otherId, now, now, ownerUserId, review.factId),
    );
  } else if (action === "discard") {
    statements.push(
      db.prepare(
        "UPDATE pi_fact SET deleted_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active' AND deleted_at IS NULL",
      ).bind(now, now, ownerUserId, review.otherId),
    );
  } else if (action === "merge" && mergedSource) {
    // 拼串后截断到单条正文上限，避免合并结果越过 2000 校验面。
    const merged = `${mergedSource.fact}\n${mergedSource.other}`
      .slice(0, PI_FACT_CONTENT_MAX);
    statements.push(
      db.prepare(
        "UPDATE pi_fact SET content = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active' AND deleted_at IS NULL",
      ).bind(merged, now, ownerUserId, review.factId),
      db.prepare(
        "UPDATE pi_fact SET status = 'historical', superseded_by = ?, valid_until = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active' AND deleted_at IS NULL",
      ).bind(review.factId, now, now, ownerUserId, review.otherId),
    );
  }

  const results = await db.batch(statements);
  if ((results[0]?.meta?.changes ?? 0) === 0) return null;
  return {...review, resolvedAt: now};
}

// ── 笔记（pi_note）───────────────────────────────────────────

function rowToNote(row: Record<string, unknown>): PiNote {
  return {
    id: asText(row.id),
    title: asText(row.title),
    content: asText(row.content),
    projectKey: asText(row.project_key),
    updateNote: asText(row.update_note),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  };
}

/** 笔记列表：可按 project_key 过滤。
 *  d1scan:ignore 走 pi_note_owner (owner_user_id, project_key, updated_at, id) 左前缀。 */
export async function listNotes(
  db: PiDb,
  ownerUserId: string,
  options: {projectKey?: string; limit?: number; cursor?: {updatedAt: string; id: string}} = {},
): Promise<PiNote[]> {
  const limit = options.limit ?? 50;
  const byProject = options.projectKey !== undefined;
  const clauses = ["owner_user_id = ?", "deleted_at IS NULL"];
  const binds: unknown[] = [ownerUserId];
  if (byProject) {
    clauses.push("project_key = ?");
    binds.push(options.projectKey);
  }
  if (options.cursor) {
    clauses.push("(updated_at, id) < (?, ?)");
    binds.push(options.cursor.updatedAt, options.cursor.id);
  }
  const sql = `SELECT * FROM pi_note WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC, id DESC LIMIT ?`;
  const result = await db.prepare(sql).bind(...binds, limit).all();
  return (result.results ?? []).map(rowToNote);
}

/** d1scan:ignore id 是 PRIMARY KEY，点查扫 1 行。 */
export async function getNote(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiNote | null> {
  const row = await db.prepare(
    "SELECT * FROM pi_note WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(ownerUserId, id).first();
  return row ? rowToNote(row) : null;
}

export async function createNote(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: {title?: string; content?: string; projectKey?: string},
): Promise<PiNote> {
  const now = nowIso();
  await db.prepare(
    "INSERT INTO pi_note (id, owner_user_id, title, content, project_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(id, ownerUserId, input.title ?? "", input.content ?? "", input.projectKey ?? "", now, now).run();
  return {
    id, title: input.title ?? "", content: input.content ?? "",
    projectKey: input.projectKey ?? "", updateNote: "",
    createdAt: now, updatedAt: now,
  };
}

/**
 * 改名 / 追加正文。patch.content 是追加语义（方案 §6）。追加用条件 SQL 在库内判长：
 * `length(content || ?) <= 100000` 不成立则 0 行命中 → 'too_long'（并发追加不会超限）。
 */
export async function updateNote(
  db: PiDb,
  ownerUserId: string,
  id: string,
  patch: {title?: string; content?: string; updateNote?: string; projectKey?: string},
): Promise<{kind: "ok"; note: PiNote} | {kind: "too_long"} | {kind: "not_found"}> {
  const current = await getNote(db, ownerUserId, id);
  if (!current) return {kind: "not_found"};
  const title = patch.title === undefined ? current.title : patch.title;
  const projectKey = patch.projectKey === undefined ? current.projectKey : patch.projectKey;
  const updateNoteText = patch.updateNote === undefined ? current.updateNote : patch.updateNote;
  const now = nowIso();
  if (patch.content === undefined) {
    await db.prepare(
      "UPDATE pi_note SET title = ?, project_key = ?, update_note = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
    ).bind(title, projectKey, updateNoteText, now, ownerUserId, id).run();
    return {
      kind: "ok",
      note: {...current, title, projectKey, updateNote: updateNoteText, updatedAt: now},
    };
  }
  const separator = current.content === "" ? "" : "\n";
  const result = await db.prepare(
    "UPDATE pi_note SET content = content || ? || ?, title = ?, project_key = ?, update_note = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND length(content) + length(?) + ? <= ?",
  ).bind(
    separator, patch.content, title, projectKey, updateNoteText, now,
    ownerUserId, id, separator, patch.content.length, PI_NOTE_CONTENT_MAX,
  ).run();
  if ((result.meta?.changes ?? 0) === 0) return {kind: "too_long"};
  return {
    kind: "ok",
    note: {
      ...current, title, projectKey, updateNote: updateNoteText,
      content: `${current.content}${separator}${patch.content}`, updatedAt: now,
    },
  };
}

export async function softDeleteNote(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_note SET deleted_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(now, now, ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function purgeNote(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const result = await db.prepare(
    "DELETE FROM pi_note WHERE owner_user_id = ? AND id = ? AND deleted_at IS NOT NULL",
  ).bind(ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

// ── 全文检索（派生 FTS5）────────────────────────────────────

/** FTS5 表是否已建（未建 = manage-cli 还没跑重建）。
 *  d1scan:ignore sqlite_master 点查，读 1 行。 */
async function ftsReady(db: PiDb, table: string): Promise<boolean> {
  const row = await db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?",
  ).bind(table).first();
  return row !== null;
}

/**
 * 事实检索：haystack 短语匹配（中文任意子串可命中），命中后强制
 * `status='active' AND deleted_at IS NULL`（索引含退役行，方案 §17-B5）。
 * 索引未建时返回空集，不抛错也不降级成 LIKE。
 * d1scan:ignore pi_fact_fts 是 FTS5 虚拟表，MATCH 走倒排索引；fact_id 回表按主键点查 ≤ limit 行。
 */
export async function searchFacts(
  db: PiDb,
  ownerUserId: string,
  query: string,
  limit = PI_MEMORY_MAX_FACTS,
): Promise<PiFact[]> {
  const phrase = toFtsPhrase(query);
  if (phrase === "") return [];
  if (!await ftsReady(db, PI_FACT_FTS_TABLE)) return [];
  const result = await db.prepare(
    `SELECT f.* FROM ${PI_FACT_FTS_TABLE} s JOIN pi_fact f ON f.id = s.fact_id WHERE s.${PI_FACT_FTS_TABLE} MATCH ? AND f.owner_user_id = ? AND f.status = 'active' AND f.deleted_at IS NULL ORDER BY rank LIMIT ?`,
  ).bind(phrase, ownerUserId, limit).all();
  return (result.results ?? []).map(rowToFact);
}

/** 笔记检索：haystack 覆盖标题 + 正文，软删行排除。
 *  d1scan:ignore pi_note_fts 是 FTS5 虚拟表，MATCH 走倒排索引；note_id 回表按主键点查 ≤ limit 行。 */
export async function searchNotes(
  db: PiDb,
  ownerUserId: string,
  query: string,
  limit = 20,
): Promise<PiNote[]> {
  const phrase = toFtsPhrase(query);
  if (phrase === "") return [];
  if (!await ftsReady(db, PI_NOTE_FTS_TABLE)) return [];
  const result = await db.prepare(
    `SELECT n.* FROM ${PI_NOTE_FTS_TABLE} s JOIN pi_note n ON n.id = s.note_id WHERE s.${PI_NOTE_FTS_TABLE} MATCH ? AND n.owner_user_id = ? AND n.deleted_at IS NULL ORDER BY rank LIMIT ?`,
  ).bind(phrase, ownerUserId, limit).all();
  return (result.results ?? []).map(rowToNote);
}

// ── 任务（pi_task）───────────────────────────────────────────

function rowToTask(row: Record<string, unknown>): PiTask {
  return {
    id: asText(row.id),
    title: asText(row.title),
    description: asText(row.description),
    status: asText(row.status) === "done" ? "done" : "open",
    priority: Number(row.priority ?? 0),
    dueAt: nullableText(row.due_at),
    projectKey: asText(row.project_key),
    completedAt: nullableText(row.completed_at),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  };
}

/** 任务列表：默认按 due_at 升序（无 due 排后），keyset 用 (updated_at, id)。
 *  d1scan:ignore 走 pi_task_owner (owner_user_id, status, due_at) 左前缀。 */
export async function listTasks(
  db: PiDb,
  ownerUserId: string,
  options: {status?: string; limit?: number; cursor?: {updatedAt: string; id: string}} = {},
): Promise<PiTask[]> {
  const limit = options.limit ?? 50;
  const byStatus = options.status === "open" || options.status === "done";
  const clauses = ["owner_user_id = ?", "deleted_at IS NULL"];
  const binds: unknown[] = [ownerUserId];
  if (byStatus) {
    clauses.push("status = ?");
    binds.push(options.status);
  }
  if (options.cursor) {
    clauses.push("(updated_at, id) < (?, ?)");
    binds.push(options.cursor.updatedAt, options.cursor.id);
  }
  const sql = `SELECT * FROM pi_task WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC, id DESC LIMIT ?`;
  const result = await db.prepare(sql).bind(...binds, limit).all();
  return (result.results ?? []).map(rowToTask);
}

/** d1scan:ignore id 是 PRIMARY KEY，点查扫 1 行。 */
export async function getTask(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiTask | null> {
  const row = await db.prepare(
    "SELECT * FROM pi_task WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(ownerUserId, id).first();
  return row ? rowToTask(row) : null;
}

export async function createTask(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: {title: string; description?: string; priority?: number; dueAt?: string; projectKey?: string},
): Promise<PiTask> {
  const now = nowIso();
  const task: PiTask = {
    id,
    title: input.title,
    description: input.description ?? "",
    status: "open",
    priority: input.priority ?? 0,
    dueAt: input.dueAt ?? null,
    projectKey: input.projectKey ?? "",
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.prepare(
    "INSERT INTO pi_task (id, owner_user_id, title, description, status, priority, due_at, project_key, created_at, updated_at) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)",
  ).bind(
    id, ownerUserId, task.title, task.description, task.priority,
    task.dueAt, task.projectKey, now, now,
  ).run();
  return task;
}

export async function updateTask(
  db: PiDb,
  ownerUserId: string,
  id: string,
  patch: {title?: string; description?: string; priority?: number; dueAt?: string | null; projectKey?: string},
): Promise<PiTask | null> {
  const current = await getTask(db, ownerUserId, id);
  if (!current) return null;
  const title = patch.title === undefined ? current.title : patch.title;
  const description = patch.description === undefined ? current.description : patch.description;
  const priority = patch.priority === undefined ? current.priority : patch.priority;
  const dueAt = patch.dueAt === undefined ? current.dueAt : patch.dueAt;
  const projectKey = patch.projectKey === undefined ? current.projectKey : patch.projectKey;
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_task SET title = ?, description = ?, priority = ?, due_at = ?, project_key = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
  ).bind(title, description, priority, dueAt, projectKey, now, ownerUserId, id).run();
  return {...current, title, description, priority, dueAt, projectKey, updatedAt: now};
}

/**
 * 完成任务：`WHERE completed_at IS NULL` 保证幂等且不覆盖首次完成时间。
 * 0 行命中 = 已完（或不存在），由 handler 区分（先 getTask 判存在）。
 */
export async function completeTask(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_task SET status = 'done', completed_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND completed_at IS NULL AND deleted_at IS NULL",
  ).bind(now, now, ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function softDeleteTask(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_task SET deleted_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(now, now, ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

// ── 提醒规则（pi_rule / pi_rule_run）─────────────────────────

function rowToRule(row: Record<string, unknown>): PiRule {
  const kind = asText(row.kind);
  return {
    id: asText(row.id),
    name: asText(row.name),
    kind: kind === "digest" || kind === "agent_prompt" ? kind : "reminder",
    message: asText(row.message),
    scheduleSpec: asText(row.schedule_spec),
    timezone: asText(row.timezone),
    enabled: Number(row.enabled ?? 0) === 1,
    nextRunAt: nullableText(row.next_run_at),
    lastRunAt: nullableText(row.last_run_at),
    runCount: Number(row.run_count ?? 0),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  };
}

function rowToRuleRun(row: Record<string, unknown>): PiRuleRun {
  const status = asText(row.status);
  return {
    id: asText(row.id),
    ruleId: asText(row.rule_id),
    startedAt: asText(row.started_at),
    finishedAt: nullableText(row.finished_at),
    status: status === "ok" || status === "failed" ? status : "running",
    result: nullableText(row.result),
    error: nullableText(row.error),
  };
}

/** d1scan:ignore 走 pi_rule_owner (owner_user_id, enabled, next_run_at) 左前缀。 */
export async function listRules(
  db: PiDb,
  ownerUserId: string,
  limit = 100,
): Promise<PiRule[]> {
  const result = await db.prepare(
    "SELECT * FROM pi_rule WHERE owner_user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC, id DESC LIMIT ?",
  ).bind(ownerUserId, limit).all();
  return (result.results ?? []).map(rowToRule);
}

/** d1scan:ignore id 是 PRIMARY KEY，点查扫 1 行。 */
export async function getRule(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiRule | null> {
  const row = await db.prepare(
    "SELECT * FROM pi_rule WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(ownerUserId, id).first();
  return row ? rowToRule(row) : null;
}

export async function createRule(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: {
    name: string; kind?: PiRuleKind; message?: string; scheduleSpec: string;
    timezone?: string; enabled?: boolean; nextRunAt?: string | null;
  },
): Promise<PiRule> {
  const now = nowIso();
  const kind: PiRuleKind = input.kind ?? "reminder";
  // agent_prompt 默认关闭：它是唯一会调 AI 的规则类型，误开会产生 token 消耗。
  const enabled = input.enabled ?? kind !== "agent_prompt";
  const rule: PiRule = {
    id,
    name: input.name,
    kind,
    message: input.message ?? "",
    scheduleSpec: input.scheduleSpec,
    timezone: input.timezone ?? "Asia/Shanghai",
    enabled,
    nextRunAt: input.nextRunAt ?? null,
    lastRunAt: null,
    runCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  await db.prepare(
    "INSERT INTO pi_rule (id, owner_user_id, name, kind, message, schedule_spec, timezone, enabled, next_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    id, ownerUserId, rule.name, rule.kind, rule.message, rule.scheduleSpec,
    rule.timezone, rule.enabled ? 1 : 0, rule.nextRunAt, now, now,
  ).run();
  return rule;
}

export async function updateRule(
  db: PiDb,
  ownerUserId: string,
  id: string,
  patch: {
    name?: string; kind?: PiRuleKind; message?: string; scheduleSpec?: string;
    timezone?: string; enabled?: boolean; nextRunAt?: string | null;
  },
): Promise<PiRule | null> {
  const current = await getRule(db, ownerUserId, id);
  if (!current) return null;
  const name = patch.name === undefined ? current.name : patch.name;
  const kind = patch.kind === undefined ? current.kind : patch.kind;
  const message = patch.message === undefined ? current.message : patch.message;
  const scheduleSpec = patch.scheduleSpec === undefined ? current.scheduleSpec : patch.scheduleSpec;
  const timezone = patch.timezone === undefined ? current.timezone : patch.timezone;
  const enabled = patch.enabled === undefined ? current.enabled : patch.enabled;
  const nextRunAt = patch.nextRunAt === undefined ? current.nextRunAt : patch.nextRunAt;
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_rule SET name = ?, kind = ?, message = ?, schedule_spec = ?, timezone = ?, enabled = ?, next_run_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
  ).bind(name, kind, message, scheduleSpec, timezone, enabled ? 1 : 0, nextRunAt, now, ownerUserId, id).run();
  return {
    ...current, name, kind, message, scheduleSpec, timezone, enabled, nextRunAt, updatedAt: now,
  };
}

export async function softDeleteRule(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_rule SET deleted_at = ?, enabled = 0, updated_at = ? WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(now, now, ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** cron 扫描的到期规则：带 `ownerUserId`，agent_prompt 的 runner 才能按账号取 provider。 */
export type PiDueRule = PiRule & {ownerUserId: string};

/**
 * cron 扫描：跨账号取到期规则（管理员规则对所有账号生效，故不带 owner 过滤）。
 * d1scan:ignore 走 pi_rule_due (enabled, next_run_at) 区间索引，只扫已到期行。
 */
export async function dueRules(db: PiDb, now: string, limit = 200): Promise<PiDueRule[]> {
  const result = await db.prepare(
    "SELECT * FROM pi_rule WHERE enabled = 1 AND deleted_at IS NULL AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC, id ASC LIMIT ?",
  ).bind(now, limit).all();
  return (result.results ?? []).map((row) => ({
    ...rowToRule(row),
    ownerUserId: asText(row.owner_user_id),
  }));
}

/** advanceRule 的 statement 形态：只绑定不执行，供 `fireRule` 用 db.batch 与 finishRun 原子提交。 */
export function advanceRuleStatement(
  db: PiDb,
  ruleId: string,
  lastRunAt: string,
  nextRunAt: string | null,
  enabled: boolean,
): PiDbPreparedStatement {
  return db.prepare(
    "UPDATE pi_rule SET last_run_at = ?, next_run_at = ?, run_count = run_count + 1, enabled = ?, updated_at = ? WHERE id = ?",
  ).bind(lastRunAt, nextRunAt, enabled ? 1 : 0, lastRunAt, ruleId);
}

/** disableRule 的 statement 形态：只绑定不执行，供 `fireRule` 关规则分支用 db.batch 与 finishRun 原子提交。 */
export function disableRuleStatement(
  db: PiDb,
  ruleId: string,
): PiDbPreparedStatement {
  const now = nowIso();
  return db.prepare(
    "UPDATE pi_rule SET enabled = 0, next_run_at = NULL, updated_at = ? WHERE id = ?",
  ).bind(now, ruleId);
}

/** 关闭规则（computeNextRun 超 400 天时用；与 advanceRule 分开以免 run_count 被推）。 */
export async function disableRule(db: PiDb, ruleId: string): Promise<void> {
  await disableRuleStatement(db, ruleId).run();
}

/** 跳过一次陈旧触发点：只推 next_run_at，不增 run_count、不写执行记录。 */
export async function skipRule(
  db: PiDb,
  ruleId: string,
  nextRunAt: string,
): Promise<void> {
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_rule SET next_run_at = ?, updated_at = ? WHERE id = ?",
  ).bind(nextRunAt, now, ruleId).run();
}

export async function startRun(
  db: PiDb,
  id: string,
  ruleId: string,
): Promise<PiRuleRun> {
  const now = nowIso();
  await db.prepare(
    "INSERT INTO pi_rule_run (id, rule_id, started_at, status, created_at) VALUES (?, ?, ?, 'running', ?)",
  ).bind(id, ruleId, now, now).run();
  return {
    id, ruleId, startedAt: now, finishedAt: null,
    status: "running", result: null, error: null,
  };
}

/** H1 孤儿回收：把某规则遗留的 `status='running'` 行判 failed。
 *  本次要开新跑 = 上一轮已死（cron 每小时一轮、同规则顺序执行不并发），
 *  否则崩溃残留的 running 行会永久挂着（pruneRuleRuns 按 OFFSET 留 500，不按 status 回收）。 */
export async function reclaimStaleRunningRuns(
  db: PiDb,
  ruleId: string,
): Promise<number> {
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_rule_run SET finished_at = ?, status = 'failed', error = ? WHERE rule_id = ? AND status = 'running'",
  ).bind(now, "stale running run reclaimed by a newer fire", ruleId).run();
  return result.meta?.changes ?? 0;
}

/** finishRun 的 statement 形态：只绑定不执行，供 `fireRule` 用 db.batch 与 advanceRule 原子提交。 */
export function finishRunStatement(
  db: PiDb,
  id: string,
  status: "ok" | "failed",
  result?: string | null,
  error?: string | null,
): PiDbPreparedStatement {
  const now = nowIso();
  return db.prepare(
    "UPDATE pi_rule_run SET finished_at = ?, status = ?, result = ?, error = ? WHERE id = ?",
  ).bind(now, status, result ?? null, error ?? null, id);
}

export async function finishRun(
  db: PiDb,
  id: string,
  status: "ok" | "failed",
  result?: string | null,
  error?: string | null,
): Promise<void> {
  await finishRunStatement(db, id, status, result, error).run();
}

/** d1scan:ignore 走 pi_rule_run_rule (rule_id, started_at) 左前缀，每规则取前 N 条。 */
export async function listRuleRuns(
  db: PiDb,
  ownerUserId: string,
  ruleId?: string,
  limit = 50,
): Promise<PiRuleRun[]> {
  const sql = ruleId
    ? "SELECT r.* FROM pi_rule_run r JOIN pi_rule p ON p.id = r.rule_id WHERE p.owner_user_id = ? AND r.rule_id = ? ORDER BY r.started_at DESC, r.id DESC LIMIT ?"
    : "SELECT r.* FROM pi_rule_run r JOIN pi_rule p ON p.id = r.rule_id WHERE p.owner_user_id = ? ORDER BY r.started_at DESC, r.id DESC LIMIT ?";
  const result = ruleId
    ? await db.prepare(sql).bind(ownerUserId, ruleId, limit).all()
    : await db.prepare(sql).bind(ownerUserId, limit).all();
  return (result.results ?? []).map(rowToRuleRun);
}

/** 执行记录只留最近 500 条（全局，按 started_at 倒序的第 501 条起删除）。 */
export async function pruneRuleRuns(db: PiDb): Promise<void> {
  await db.prepare(
    "DELETE FROM pi_rule_run WHERE id IN (SELECT id FROM pi_rule_run ORDER BY started_at DESC, id DESC LIMIT -1 OFFSET ?)",
  ).bind(PI_RULE_RUN_KEEP).run();
}

// ── 用量（pi_usage_daily）────────────────────────────────────

/** UTC 日界（免费额度 00:00 UTC 重置 = 北京 08:00）；禁用本地日界，会错 8 小时。 */
export function utcDay(at: Date = new Date()): string {
  return at.toISOString().slice(0, 10);
}

export interface PiUsageDelta {
  aiRequests?: number;
  inputTokens?: number;
  outputTokens?: number;
  toolCalls?: number;
  aiErrors?: number;
}

export interface PiUsageOptions {
  /** 日界，默认 UTC 今天。 */
  day?: string;
  /** 计数条件：只在同批次的那次业务写真正生效时才累加。 */
  guard?: {sql: string; binds: unknown[]};
}

/** 只生成 statement，不执行——写工具要把它和业务写、审计日志塞进同一 `db.batch`。 */
export function prepareUsage(
  db: PiDb,
  ownerUserId: string,
  delta: PiUsageDelta,
  options: PiUsageOptions = {},
): PiDbPreparedStatement {
  const day = options.day ?? utcDay();
  const values = [
    day,
    ownerUserId,
    delta.aiRequests ?? 0,
    delta.inputTokens ?? 0,
    delta.outputTokens ?? 0,
    delta.toolCalls ?? 0,
    delta.aiErrors ?? 0,
  ];
  const upsert =
    "ON CONFLICT (day, owner_user_id) DO UPDATE SET " +
    "ai_requests = ai_requests + excluded.ai_requests, " +
    "input_tokens = input_tokens + excluded.input_tokens, " +
    "output_tokens = output_tokens + excluded.output_tokens, " +
    "tool_calls = tool_calls + excluded.tool_calls, " +
    "ai_errors = ai_errors + excluded.ai_errors";
  const columns =
    "(day, owner_user_id, ai_requests, input_tokens, output_tokens, tool_calls, ai_errors)";
  if (!options.guard) {
    return db.prepare(`INSERT INTO pi_usage_daily ${columns} VALUES (?, ?, ?, ?, ?, ?, ?) ${upsert}`)
      .bind(...values);
  }
  return db.prepare(
    `INSERT INTO pi_usage_daily ${columns} SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${options.guard.sql} ${upsert}`,
  ).bind(...values, ...options.guard.binds);
}

function rowToUsage(row: Record<string, unknown>): PiUsageDay {
  return {
    day: asText(row.day),
    aiRequests: Number(row.ai_requests ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    toolCalls: Number(row.tool_calls ?? 0),
    aiErrors: Number(row.ai_errors ?? 0),
  };
}

/** d1scan:ignore 主键 (day, owner_user_id) 点查，单行。 */
export async function getUsageDay(
  db: PiDb,
  ownerUserId: string,
  day: string,
): Promise<PiUsageDay | null> {
  const row = await db.prepare(
    "SELECT * FROM pi_usage_daily WHERE day = ? AND owner_user_id = ?",
  ).bind(day, ownerUserId).first();
  return row ? rowToUsage(row) : null;
}

/** 近 N 天（含今天）按 day 升序；缺日由调用方补 0（不改库）。
 *  d1scan:ignore 走主键 (day, owner_user_id) 的区间扫描，最多 N=7 行。 */
export async function listUsageDays(
  db: PiDb,
  ownerUserId: string,
  days: number,
  at: Date = new Date(),
): Promise<PiUsageDay[]> {
  const from = utcDay(new Date(at.getTime() - (days - 1) * 86_400_000));
  const result = await db.prepare(
    "SELECT * FROM pi_usage_daily WHERE owner_user_id = ? AND day >= ? AND day <= ? ORDER BY day ASC",
  ).bind(ownerUserId, from, utcDay(at)).all();
  return (result.results ?? []).map(rowToUsage);
}

// ── AI 提供商（pi_ai_provider，D7）────────────────────────────

function rowToProvider(row: Record<string, unknown>): PiAiProvider {
  const apiType = asText(row.api_type);
  return {
    id: asText(row.id),
    name: asText(row.name),
    baseUrl: asText(row.base_url),
    modelId: asText(row.model_id),
    apiType: apiType === "anthropic-messages" ? "anthropic-messages" : "openai-completions",
    apiKeyRef: asText(row.api_key_ref),
    priority: Number(row.priority ?? 100),
    enabled: Number(row.enabled ?? 0) === 1,
    lastError: nullableText(row.last_error),
    lastErrorAt: nullableText(row.last_error_at),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  };
}

/**
 * 列表按 `priority ASC, id ASC`——同 priority 用 id 稳定 tie-break，
 * 否则两家同优先级 provider 的接管顺序会随查询计划变化（D7 顺序必须可复现）。
 *
 * d1scan:ignore 走 pi_ai_provider_owner (owner_user_id, enabled, priority, id) 左前缀。
 */
export async function listAiProviders(
  db: PiDb,
  ownerUserId: string,
  options: {enabledOnly?: boolean} = {},
): Promise<PiAiProvider[]> {
  const clauses = ["owner_user_id = ?", "deleted_at IS NULL"];
  if (options.enabledOnly) clauses.push("enabled = 1");
  const result = await db.prepare(
    `SELECT * FROM pi_ai_provider WHERE ${clauses.join(" AND ")} ORDER BY priority ASC, id ASC`,
  ).bind(ownerUserId).all();
  return (result.results ?? []).map(rowToProvider);
}

/** d1scan:ignore 主键点查，单行。 */
export async function getAiProvider(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiAiProvider | null> {
  const row = await db.prepare(
    "SELECT * FROM pi_ai_provider WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(ownerUserId, id).first();
  return row ? rowToProvider(row) : null;
}

export interface PiAiProviderInput {
  name: string;
  baseUrl: string;
  modelId: string;
  apiType?: PiAiApiType;
  apiKeyRef: string;
  priority?: number;
  enabled?: boolean;
}

export async function createAiProvider(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: PiAiProviderInput,
): Promise<PiAiProvider> {
  const now = nowIso();
  const provider: PiAiProvider = {
    id,
    name: input.name,
    baseUrl: input.baseUrl,
    modelId: input.modelId,
    apiType: input.apiType ?? "openai-completions",
    apiKeyRef: input.apiKeyRef,
    priority: input.priority ?? 100,
    enabled: input.enabled ?? true,
    lastError: null,
    lastErrorAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.prepare(
    "INSERT INTO pi_ai_provider (id, owner_user_id, name, base_url, model_id, api_type, api_key_ref, priority, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    id, ownerUserId, provider.name, provider.baseUrl, provider.modelId,
    provider.apiType, provider.apiKeyRef, provider.priority,
    provider.enabled ? 1 : 0, now, now,
  ).run();
  return provider;
}

/** 合并式更新：未传字段保持原值（禁 spread 覆盖，避免把未传字段写成 undefined）。 */
export async function updateAiProvider(
  db: PiDb,
  ownerUserId: string,
  id: string,
  patch: Partial<PiAiProviderInput>,
): Promise<PiAiProvider | null> {
  const current = await getAiProvider(db, ownerUserId, id);
  if (!current) return null;
  const name = patch.name ?? current.name;
  const baseUrl = patch.baseUrl ?? current.baseUrl;
  const modelId = patch.modelId ?? current.modelId;
  const apiType = patch.apiType ?? current.apiType;
  const apiKeyRef = patch.apiKeyRef ?? current.apiKeyRef;
  const priority = patch.priority ?? current.priority;
  const enabled = patch.enabled ?? current.enabled;
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_ai_provider SET name = ?, base_url = ?, model_id = ?, api_type = ?, api_key_ref = ?, priority = ?, enabled = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
  ).bind(
    name, baseUrl, modelId, apiType, apiKeyRef, priority,
    enabled ? 1 : 0, now, ownerUserId, id,
  ).run();
  return {
    ...current, name, baseUrl, modelId, apiType, apiKeyRef, priority, enabled, updatedAt: now,
  };
}

/** 只切启停；0 行命中 = 不存在或已删。 */
export async function toggleAiProvider(
  db: PiDb,
  ownerUserId: string,
  id: string,
  enabled: boolean,
): Promise<boolean> {
  const result = await db.prepare(
    "UPDATE pi_ai_provider SET enabled = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(enabled ? 1 : 0, nowIso(), ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** 软删行、保留 Secret：Secret 是部署侧资源，删行不能动它（D7 红线）。 */
export async function deleteAiProvider(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_ai_provider SET deleted_at = ?, enabled = 0, updated_at = ? WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(now, now, ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * 记一次切换失败原因。由 `callWithFallback` 在独立 try/catch 里调用：
 * 写失败只影响展示，不能把主流程从「切换下一家」变成「整轮失败」。
 */
export async function recordAiProviderError(
  db: PiDb,
  ownerUserId: string,
  id: string,
  message: string,
): Promise<void> {
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_ai_provider SET last_error = ?, last_error_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND deleted_at IS NULL",
  ).bind(message.slice(0, 500), now, now, ownerUserId, id).run();
}
