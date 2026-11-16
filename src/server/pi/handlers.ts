/**
 * 独立「Pi 助手」模块（ADR-0077）的 handler 层：Zod 校验 → AppError → 调 store。
 * 校验真源在 @/shared/Pi，这里只 import 不重写。
 *
 * 固定四段式：safeParse → 失败抛 AppError(key, 400) → id 在 handler 生成 →
 * 调 store。do_name UNIQUE 冲突最多重试 1 次，第 2 次 409 doNameConflict。
 */

import {AppError} from "@/shared/errors";
import {randomShortUUID} from "@/shared/StringUtils";
import {
  piPromptSchema,
  piSessionCreateSchema,
  piSessionUpdateSchema,
} from "@/shared/Pi";
import type {PiDb, PiSessionAdmin} from "./types";
import {
  createPiSession,
  getPiSession,
  loadPiSessions,
  markDeleting,
  purgePiSession,
  softDeletePiSession,
  touchPiSessionOperation,
  updatePiSession,
} from "./store";

export const PI_ERRORS = {
  invalidInput: "errors.pi.invalidInput",
  notFound: "errors.pi.notFound",
  purgeNeedsDelete: "errors.pi.purgeNeedsDelete",
  aiNotConfigured: "errors.pi.aiNotConfigured",
  agentBusy: "errors.pi.agentBusy",
  operationNotFound: "errors.pi.operationNotFound",
  modelInvalid: "errors.pi.modelInvalid",
  quotaExceeded: "errors.pi.quotaExceeded",
  transcriptMissing: "errors.pi.transcriptMissing",
  turnLimit: "errors.pi.turnLimit",
  doNameConflict: "errors.pi.doNameConflict",
  actionRollbackFailed: "errors.pi.actionRollbackFailed",
  pendingActionExpired: "errors.pi.pendingActionExpired",
  pendingActionVersion: "errors.pi.pendingActionVersion",
  ruleConflict: "errors.pi.ruleConflict",
  usageMissing: "errors.pi.usageMissing",
  providerConfigInvalid: "errors.pi.providerConfigInvalid",
  allProvidersFailed: "errors.pi.allProvidersFailed",
} as const;

export async function listPiSessionsHandler(
  db: PiDb,
  ownerUserId: string,
  cursor?: {updatedAt: string; id: string},
): Promise<{entries: PiSessionAdmin[]}> {
  return {entries: await loadPiSessions(db, ownerUserId, 50, cursor)};
}

export async function createPiSessionHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
  modelId: string | null,
): Promise<PiSessionAdmin> {
  const parsed = piSessionCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  // do_name UNIQUE 冲突最多重试 1 次（禁止无限重试）。
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const id = randomShortUUID();
    try {
      return await createPiSession(
        db, ownerUserId, id, parsed.data, Date.now(), modelId,
      );
    } catch (error) {
      const conflict = error instanceof Error &&
        /UNIQUE constraint failed/i.test(error.message);
      if (!conflict || attempt === 1) {
        if (conflict) throw new AppError(PI_ERRORS.doNameConflict, 409);
        throw error;
      }
    }
  }
  throw new AppError(PI_ERRORS.doNameConflict, 409);
}

export async function getPiSessionHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiSessionAdmin> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const session = await getPiSession(db, ownerUserId, id);
  if (!session) throw new AppError(PI_ERRORS.notFound, 404);
  return session;
}

export async function updatePiSessionHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  body: unknown,
): Promise<PiSessionAdmin> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piSessionUpdateSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const updated = await updatePiSession(db, ownerUserId, id, parsed.data);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

/** 软删（写 deleted_at）。 */
export async function deletePiSessionHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await softDeletePiSession(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}

/** 物删：只对已软删行；先 markDeleting 栅栏（在途 409），由调用方先 destroyStorage。 */
export async function markPiSessionDeletingHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleting: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await markDeleting(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleting: true};
}

export async function purgePiSessionHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{purged: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await purgePiSession(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.purgeNeedsDelete, 409);
  return {purged: true};
}

/** prompt 入参校验；返回 text + operationId 供端点调 DO。 */
export function parsePiPrompt(body: unknown): {text: string; operationId: string} {
  const parsed = piPromptSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  return parsed.data;
}

export async function touchPiSessionOperationHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  operationId: string,
  modelId?: string | null,
): Promise<void> {
  await touchPiSessionOperation(db, ownerUserId, id, operationId, modelId);
}
