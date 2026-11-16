/**
 * 独立「Pi 助手」模块（ADR-0077）的 D1 纯读写层。
 *
 * 只碰 `pi_*` 表，不 import env；DO 内的 transcript/inbox/tasks 由 Pi Durable
 * 自己的 SQLite 承载，两库物理隔离、互不 join（ADR-0077 D1）。
 * 所有查询必带 `owner_user_id = ?`（账号隔离，安全边界 §11）。
 * 时间只用 nowIso()（UTC 秒精度），不混 CURRENT_TIMESTAMP。
 */

import type {
  PiDb,
  PiFact,
  PiFactReview,
  PiNote,
  PiSessionAdmin,
  PiSessionInput,
} from "./types";
import type {PiFactStatus} from "@/shared/Pi";
import {
  PI_DO_NAME_PREFIX,
  PI_MEMORY_MAX_FACTS,
  PI_NOTE_CONTENT_MAX,
} from "@/shared/Pi";
import {PI_FACT_FTS_TABLE, PI_NOTE_FTS_TABLE, toFtsPhrase} from "@/shared/ItemSearchSql";

function asText(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function nullableText(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value);
  return s === "" ? null : s;
}

function nowIso(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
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
  return result.success;
}

export async function purgePiSession(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const result = await db.prepare(
    "DELETE FROM pi_session WHERE owner_user_id = ? AND id = ? AND deleted_at IS NOT NULL",
  ).bind(ownerUserId, id).run();
  return result.success;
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
  return result.success;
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

function rowToFact(row: Record<string, unknown>): PiFact {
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
  input: {content: string; category?: string; source?: string; status?: PiFactStatus},
): Promise<PiFact> {
  const now = nowIso();
  const status: PiFactStatus = input.status ?? "active";
  await db.prepare(
    "INSERT INTO pi_fact (id, owner_user_id, content, category, source, status, valid_from, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    id, ownerUserId, input.content, input.category ?? "", input.source ?? "",
    status, now, now, now,
  ).run();
  return {
    id, content: input.content, category: input.category ?? "",
    source: input.source ?? "", status, supersededBy: null,
    validFrom: now, validUntil: null, createdAt: now, updatedAt: now,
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
 * 处理评审：单 batch 置 `resolved_at`；resolution='supersede' 时同批把 fact_id
 * 转 historical 并指向 other_id（两条语句要么都生效要么都不生效）。
 * 条件 `resolved_at IS NULL` 保证 exactly-once：重复处理 0 行命中返回 null。
 */
export async function resolveFactReview(
  db: PiDb,
  ownerUserId: string,
  reviewId: string,
  resolution: "supersede" | "dismiss",
): Promise<PiFactReview | null> {
  const current = await db.prepare(
    "SELECT * FROM pi_fact_review WHERE owner_user_id = ? AND id = ? AND resolved_at IS NULL",
  ).bind(ownerUserId, reviewId).first();
  if (!current) return null;
  const review = rowToFactReview(current);
  const now = nowIso();
  const statements = [
    db.prepare(
      "UPDATE pi_fact_review SET resolved_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND resolved_at IS NULL",
    ).bind(now, now, ownerUserId, reviewId),
  ];
  if (resolution === "supersede") {
    statements.push(
      db.prepare(
        "UPDATE pi_fact SET status = 'historical', superseded_by = ?, valid_until = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active' AND deleted_at IS NULL",
      ).bind(review.otherId, now, now, ownerUserId, review.factId),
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
 * 改名 / 追加正文。追加用条件 SQL 在库内判长：
 * `length(content || ?) <= 100000` 不成立则 0 行命中 → 'too_long'（并发追加不会超限）。
 */
export async function updateNote(
  db: PiDb,
  ownerUserId: string,
  id: string,
  patch: {title?: string; append?: string; updateNote?: string; projectKey?: string},
): Promise<{kind: "ok"; note: PiNote} | {kind: "too_long"} | {kind: "not_found"}> {
  const current = await getNote(db, ownerUserId, id);
  if (!current) return {kind: "not_found"};
  const title = patch.title === undefined ? current.title : patch.title;
  const projectKey = patch.projectKey === undefined ? current.projectKey : patch.projectKey;
  const updateNoteText = patch.updateNote === undefined ? current.updateNote : patch.updateNote;
  const now = nowIso();
  if (patch.append === undefined) {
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
    separator, patch.append, title, projectKey, updateNoteText, now,
    ownerUserId, id, separator, patch.append.length, PI_NOTE_CONTENT_MAX,
  ).run();
  if ((result.meta?.changes ?? 0) === 0) return {kind: "too_long"};
  return {
    kind: "ok",
    note: {
      ...current, title, projectKey, updateNote: updateNoteText,
      content: `${current.content}${separator}${patch.append}`, updatedAt: now,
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
