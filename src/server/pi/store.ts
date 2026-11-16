/**
 * 独立「Pi 助手」模块（ADR-0077）的 D1 纯读写层。
 *
 * 只碰 `pi_*` 表，不 import env；DO 内的 transcript/inbox/tasks 由 Pi Durable
 * 自己的 SQLite 承载，两库物理隔离、互不 join（ADR-0077 D1）。
 * 所有查询必带 `owner_user_id = ?`（账号隔离，安全边界 §11）。
 * 时间只用 nowIso()（UTC 秒精度），不混 CURRENT_TIMESTAMP。
 */

import type {PiDb, PiSessionAdmin, PiSessionInput} from "./types";
import {PI_DO_NAME_PREFIX} from "@/shared/Pi";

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
