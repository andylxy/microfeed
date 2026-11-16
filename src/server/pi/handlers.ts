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
  piFactCorrectSchema,
  piFactCreateSchema,
  piFactReviewCreateSchema,
  piFactReviewResolveSchema,
  piFactUpdateSchema,
  piNoteCreateSchema,
  piNoteUpdateSchema,
  piPromptSchema,
  piRuleCreateSchema,
  piRuleUpdateSchema,
  piSessionCreateSchema,
  piSessionUpdateSchema,
  piTaskCreateSchema,
  piTaskUpdateSchema,
} from "@/shared/Pi";
import type {
  PiDb,
  PiFact,
  PiFactReview,
  PiNote,
  PiRule,
  PiRuleRun,
  PiSessionAdmin,
  PiTask,
} from "./types";
import {
  completeTask,
  correctFact,
  createFact,
  createFactReview,
  createNote,
  createPiSession,
  createRule,
  createTask,
  getFact,
  getNote,
  getPiSession,
  getRule,
  getTask,
  listFactReviews,
  listFacts,
  listNotes,
  listRuleRuns,
  listRules,
  listTasks,
  loadPiSessions,
  markDeleting,
  purgeNote,
  purgePiSession,
  resolveFactReview,
  searchFacts,
  searchNotes,
  softDeleteFact,
  softDeleteNote,
  softDeletePiSession,
  softDeleteRule,
  softDeleteTask,
  touchPiSessionOperation,
  updateFact,
  updateNote,
  updatePiSession,
  updateRule,
  updateTask,
} from "./store";
import {computeNextRun, fireRule, type PiAgentPromptRunner, type PiFireResult} from "./scheduling";
import {renderFactSections, selectRelevantFacts} from "./recall";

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

// ── 记忆：事实 ────────────────────────────────────────────────

export async function listPiFactsHandler(
  db: PiDb,
  ownerUserId: string,
  query: {status?: string; limit?: string; cursorUpdatedAt?: string; cursorId?: string},
): Promise<{entries: PiFact[]}> {
  const status = query.status === "historical" || query.status === "uncertain"
    ? query.status
    : "active";
  const limit = clampLimit(query.limit, 50);
  const cursor = query.cursorUpdatedAt && query.cursorId
    ? {updatedAt: query.cursorUpdatedAt, id: query.cursorId}
    : undefined;
  return {
    entries: await listFacts(db, ownerUserId, {status, limit, cursor}),
  };
}

export async function createPiFactHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
): Promise<PiFact> {
  const parsed = piFactCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  return createFact(db, ownerUserId, randomShortUUID(), parsed.data);
}

export async function getPiFactHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiFact> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const fact = await getFact(db, ownerUserId, id);
  if (!fact) throw new AppError(PI_ERRORS.notFound, 404);
  return fact;
}

export async function updatePiFactHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  body: unknown,
): Promise<PiFact> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piFactUpdateSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const updated = await updateFact(db, ownerUserId, id, parsed.data);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

/** 软删：事实保留在 historical 语义之外，只标 deleted_at（评审链仍可追溯）。 */
export async function deletePiFactHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await softDeleteFact(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}

/** 纠错：新行 active + 旧行 historical（同 batch）；旧行已被并发取代 → 409。 */
export async function correctPiFactHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
): Promise<PiFact> {
  const parsed = piFactCorrectSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  const old = await getFact(db, ownerUserId, parsed.data.factId);
  if (!old) throw new AppError(PI_ERRORS.notFound, 404);
  if (old.status !== "active") {
    throw new AppError(PI_ERRORS.ruleConflict, 409);
  }
  const result = await correctFact(
    db, ownerUserId, randomShortUUID(), parsed.data.factId,
    parsed.data.content, parsed.data.category,
  );
  if (!result.superseded) throw new AppError(PI_ERRORS.ruleConflict, 409);
  return result.fact;
}

// ── 记忆：评审 ────────────────────────────────────────────────

export async function listPiFactReviewsHandler(
  db: PiDb,
  ownerUserId: string,
  query: {includeResolved?: string; limit?: string},
): Promise<{entries: PiFactReview[]}> {
  return {
    entries: await listFactReviews(db, ownerUserId, {
      includeResolved: query.includeResolved === "1",
      limit: clampLimit(query.limit, 50),
    }),
  };
}

/**
 * 评审端点两种语义（同一 handler，方案 §7 记忆 9 handler 内）：
 * - 创建：`{factId, otherId, relationship, reason?}`
 * - 处理：`{reviewId, resolution: 'supersede' | 'dismiss'}`（exactly-once，重复 → 409）
 */
export async function submitPiFactReviewHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
): Promise<PiFactReview | {resolved: true}> {
  const record = body as {reviewId?: unknown} | null;
  if (record && typeof record.reviewId === "string" && record.reviewId !== "") {
    const parsedResolve = piFactReviewResolveSchema.safeParse(body);
    if (!parsedResolve.success) throw new AppError(PI_ERRORS.invalidInput, 400);
    const resolved = await resolveFactReview(
      db, ownerUserId, record.reviewId, parsedResolve.data.resolution,
    );
    if (!resolved) throw new AppError(PI_ERRORS.pendingActionExpired, 409);
    return {resolved: true};
  }
  const parsed = piFactReviewCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  const fact = await getFact(db, ownerUserId, parsed.data.factId);
  const other = await getFact(db, ownerUserId, parsed.data.otherId);
  if (!fact || !other) throw new AppError(PI_ERRORS.notFound, 404);
  return createFactReview(db, ownerUserId, randomShortUUID(), parsed.data);
}

/** 记忆检索：FTS5 + 3 段渲染（历史意图才带 historical）。 */
export async function searchPiFactsHandler(
  db: PiDb,
  ownerUserId: string,
  query: string,
): Promise<{current: PiFact[]; uncertain: PiFact[]; historical: PiFact[]}> {
  const trimmed = query.trim();
  if (trimmed === "") throw new AppError(PI_ERRORS.invalidInput, 400);
  const {current, historical} = await selectRelevantFacts(db, ownerUserId, trimmed);
  return renderFactSections({current, historical});
}

// ── 笔记 ──────────────────────────────────────────────────────

export async function listPiNotesHandler(
  db: PiDb,
  ownerUserId: string,
  query: {projectKey?: string; limit?: string; cursorUpdatedAt?: string; cursorId?: string},
): Promise<{entries: PiNote[]}> {
  const cursor = query.cursorUpdatedAt && query.cursorId
    ? {updatedAt: query.cursorUpdatedAt, id: query.cursorId}
    : undefined;
  return {
    entries: await listNotes(db, ownerUserId, {
      projectKey: query.projectKey,
      limit: clampLimit(query.limit, 50),
      cursor,
    }),
  };
}

export async function createPiNoteHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
): Promise<PiNote> {
  const parsed = piNoteCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  return createNote(db, ownerUserId, randomShortUUID(), parsed.data);
}

export async function getPiNoteHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiNote> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const note = await getNote(db, ownerUserId, id);
  if (!note) throw new AppError(PI_ERRORS.notFound, 404);
  return note;
}

/** 只改名 / 追加正文；追加后 > 100,000 字符 → 400（库内条件判长，防并发超限）。 */
export async function updatePiNoteHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  body: unknown,
): Promise<PiNote> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piNoteUpdateSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const result = await updateNote(db, ownerUserId, id, parsed.data);
  if (result.kind === "not_found") throw new AppError(PI_ERRORS.notFound, 404);
  if (result.kind === "too_long") throw new AppError(PI_ERRORS.invalidInput, 400);
  return result.note;
}

export async function deletePiNoteHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await softDeleteNote(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}

export async function purgePiNoteHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{purged: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await purgeNote(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.purgeNeedsDelete, 409);
  return {purged: true};
}

export async function searchPiNotesHandler(
  db: PiDb,
  ownerUserId: string,
  query: string,
): Promise<{entries: PiNote[]}> {
  const trimmed = query.trim();
  if (trimmed === "") throw new AppError(PI_ERRORS.invalidInput, 400);
  return {entries: await searchNotes(db, ownerUserId, trimmed)};
}

/** 列表 limit 统一夹到 [1, 200]，非法值回落默认，不因参数畸形抛 500。 */
function clampLimit(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw ?? "");
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, 200);
}

// ── 任务 ──────────────────────────────────────────────────────

export async function listPiTasksHandler(
  db: PiDb,
  ownerUserId: string,
  query: {status?: string; limit?: string; cursorUpdatedAt?: string; cursorId?: string},
): Promise<{entries: PiTask[]}> {
  const cursor = query.cursorUpdatedAt && query.cursorId
    ? {updatedAt: query.cursorUpdatedAt, id: query.cursorId}
    : undefined;
  return {
    entries: await listTasks(db, ownerUserId, {
      status: query.status,
      limit: clampLimit(query.limit, 50),
      cursor,
    }),
  };
}

export async function createPiTaskHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
): Promise<PiTask> {
  const parsed = piTaskCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  return createTask(db, ownerUserId, randomShortUUID(), parsed.data);
}

export async function getPiTaskHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiTask> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const task = await getTask(db, ownerUserId, id);
  if (!task) throw new AppError(PI_ERRORS.notFound, 404);
  return task;
}

export async function updatePiTaskHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  body: unknown,
): Promise<PiTask> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piTaskUpdateSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const updated = await updateTask(db, ownerUserId, id, parsed.data);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

/** 完成任务：幂等（已完再调用返回当前行，completed_at 不被覆盖）。 */
export async function completePiTaskHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiTask> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const task = await getTask(db, ownerUserId, id);
  if (!task) throw new AppError(PI_ERRORS.notFound, 404);
  if (task.completedAt !== null) return task;
  await completeTask(db, ownerUserId, id);
  const done = await getTask(db, ownerUserId, id);
  if (!done) throw new AppError(PI_ERRORS.notFound, 404);
  return done;
}

export async function deletePiTaskHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await softDeleteTask(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}

// ── 提醒规则 ──────────────────────────────────────────────────

export async function listPiRulesHandler(
  db: PiDb,
  ownerUserId: string,
  query: {limit?: string},
): Promise<{entries: PiRule[]}> {
  return {entries: await listRules(db, ownerUserId, clampLimit(query.limit, 100))};
}

/**
 * 新建规则：先按 schedule_spec 算 next_run_at；spec 非法直接 400
 * （不建一条永不触发的规则，也不静默置 disabled）。
 */
export async function createPiRuleHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
): Promise<PiRule> {
  const parsed = piRuleCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  const now = new Date();
  const next = computeNextRun(parsed.data.scheduleSpec, parsed.data.timezone ?? "Asia/Shanghai", now);
  if (!next) throw new AppError(PI_ERRORS.invalidInput, 400);
  return createRule(db, ownerUserId, randomShortUUID(), {
    ...parsed.data,
    nextRunAt: toIsoText(next),
  });
}

export async function getPiRuleHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiRule> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const rule = await getRule(db, ownerUserId, id);
  if (!rule) throw new AppError(PI_ERRORS.notFound, 404);
  return rule;
}

/** 改规则：改了 schedule_spec / timezone / enabled 就重算 next_run_at。 */
export async function updatePiRuleHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  body: unknown,
): Promise<PiRule> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piRuleUpdateSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const current = await getRule(db, ownerUserId, id);
  if (!current) throw new AppError(PI_ERRORS.notFound, 404);
  const scheduleSpec = parsed.data.scheduleSpec ?? current.scheduleSpec;
  const timezone = parsed.data.timezone ?? current.timezone;
  const enabled = parsed.data.enabled ?? current.enabled;
  let nextRunAt = current.nextRunAt;
  if (parsed.data.scheduleSpec !== undefined || parsed.data.timezone !== undefined || enabled) {
    const next = computeNextRun(scheduleSpec, timezone, new Date());
    if (!next) throw new AppError(PI_ERRORS.invalidInput, 400);
    nextRunAt = toIsoText(next);
  }
  const updated = await updateRule(db, ownerUserId, id, {...parsed.data, nextRunAt});
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

export async function deletePiRuleHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await softDeleteRule(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}

/** 手动触发一次：立即执行并返回执行结果（不等 cron）。 */
export async function runPiRuleHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  runner?: PiAgentPromptRunner,
): Promise<PiFireResult> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const rule = await getRule(db, ownerUserId, id);
  if (!rule) throw new AppError(PI_ERRORS.notFound, 404);
  return fireRule(db, rule, new Date(), randomShortUUID(), runner);
}

export async function listPiRuleRunsHandler(
  db: PiDb,
  ownerUserId: string,
  query: {ruleId?: string; limit?: string},
): Promise<{entries: PiRuleRun[]}> {
  return {
    entries: await listRuleRuns(
      db, ownerUserId, query.ruleId, clampLimit(query.limit, 50),
    ),
  };
}

function toIsoText(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}
