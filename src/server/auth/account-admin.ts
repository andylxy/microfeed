import {getAuthenticatorName} from "@better-auth/passkey";
import type {
  AccountPasskeySummary,
  AccountSessionSummary,
} from "@/shared/Account";
import {toInstant} from "@/shared/DateTime";

interface SessionRow {
  createdAt: Date | string;
  expiresAt: Date | string;
  id: string;
  ipAddress: string | null;
  updatedAt: Date | string;
  userAgent: string | null;
}

interface PasskeyRow {
  aaguid: string | null;
  backedUp: boolean | number;
  createdAt: Date | string | null;
  deviceType: string;
  id: string;
  name: string | null;
}

/**
 * 会话列表。时间列由 better-auth 写，实际出现过 ISO 8601、`YYYY-MM-DD HH:MM:SS`
 * （`T19`）与 `YYYY-MM-DD HH:MM:SS.SSS`（`T23`）三种写法（ADR-0088「例外②」），
 * 所以：显示走 `toInstant`（三种都认，且对不带时区标记的写法补 `Z` 按 UTC 解析，
 * 直接 `new Date(值)` 会按运行时本地时区解释），排序走 `unixepoch()`（把值解析成
 * 秒再比，不让字符串分隔符参与比较）。
 */
export async function listAccountSessions(
  database: D1Database,
  userId: string,
  currentSessionId?: string,
): Promise<AccountSessionSummary[]> {
  const rows = await database.prepare(
    `SELECT "id", "createdAt", "updatedAt", "expiresAt", "ipAddress", "userAgent"
     FROM "auth_session"
     WHERE "userId" = ?1 AND unixepoch("expiresAt") > unixepoch()
     ORDER BY CASE WHEN "id" = ?2 THEN 0 ELSE 1 END,
       unixepoch("updatedAt") DESC, unixepoch("createdAt") DESC`,
  ).bind(userId, currentSessionId ?? "").all<SessionRow>();
  return rows.results.map((row) => ({
    createdAt: toInstant(row.createdAt) ?? "",
    current: row.id === currentSessionId,
    expiresAt: toInstant(row.expiresAt) ?? "",
    id: row.id,
    ipAddress: row.ipAddress,
    updatedAt: toInstant(row.updatedAt) ?? "",
    userAgent: row.userAgent,
  }));
}

export async function revokeAccountSession(
  database: D1Database,
  userId: string,
  currentSessionId: string,
  sessionId: string,
): Promise<boolean> {
  if (sessionId === currentSessionId) return false;
  const result = await database.prepare(
    `DELETE FROM "auth_session"
     WHERE "id" = ?1 AND "userId" = ?2 AND "id" != ?3`,
  ).bind(sessionId, userId, currentSessionId).run();
  return result.meta.changes === 1;
}

export async function revokeOtherAccountSessions(
  database: D1Database,
  userId: string,
  currentSessionId: string,
): Promise<number> {
  const result = await database.prepare(
    `DELETE FROM "auth_session"
     WHERE "userId" = ?1 AND "id" != ?2`,
  ).bind(userId, currentSessionId).run();
  return result.meta.changes;
}

export async function listAccountPasskeys(
  database: D1Database,
  userId: string,
): Promise<AccountPasskeySummary[]> {
  const rows = await database.prepare(
    `SELECT "id", "name", "deviceType", "backedUp", "createdAt", "aaguid"
     FROM "passkey"
     WHERE "userId" = ?1
     ORDER BY "createdAt" DESC, "id" ASC`,
  ).bind(userId).all<PasskeyRow>();
  return rows.results.map((row) => ({
    backedUp: Boolean(row.backedUp),
    createdAt: toInstant(row.createdAt),
    deviceType: row.deviceType,
    id: row.id,
    name: row.name?.trim() || "Passkey",
    provider: getAuthenticatorName(row.aaguid) ?? null,
  }));
}
