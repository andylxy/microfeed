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
  PI_ACTION_FLAGS,
  PI_ACTION_SOURCES,
  PI_PENDING_ACTION_STATUSES,
  PI_USAGE_WINDOW_DAYS,
  piAiProviderCreateSchema,
  piAiProviderToggleSchema,
  piAiProviderUpdateSchema,
  piFactCorrectSchema,
  piFactCreateSchema,
  piFactReviewCreateSchema,
  piReviewResolveSchema,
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
  PiActionLog,
  PiAiProvider,
  PiDb,
  PiFact,
  PiFactReview,
  PiNote,
  PiPendingAction,
  PiRule,
  PiRuleRun,
  PiSessionAdmin,
  PiTask,
  PiUsageDay,
} from "./types";
import {
  completeTask,
  correctFact,
  createAiProvider,
  createFact,
  createFactReview,
  createNote,
  createPiSession,
  createRule,
  createTask,
  deleteAiProvider,
  getAiProvider,
  getFact,
  getNote,
  getPiSession,
  getRule,
  getTask,
  listAiProviders,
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
  searchNotes,
  softDeleteFact,
  softDeleteNote,
  softDeletePiSession,
  softDeleteRule,
  softDeleteTask,
  toggleAiProvider,
  touchPiSessionOperation,
  updateAiProvider,
  updateFact,
  updateNote,
  updatePiSession,
  updateRule,
  updateTask,
  listUsageDays,
  toIso,
  utcDay,
} from "./store";
import {providerDefect} from "./providers";
import {listActionLogs, rollbackAction, type PiRollbackResult} from "./action-log";
import {
  cancelPendingAction,
  confirmPendingAction,
  listPendingActions,
  type PiConfirmResult,
} from "./pending-actions";
import {computeNextRun, fireRule, type PiAgentPromptRunner, type PiFireResult} from "./scheduling";
import {renderFactSections, selectRelevantFacts} from "./recall";
import {PI_ERRORS} from "./errors";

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

/**
 * 端点层的会话守卫：不存在 404、在途物删 409。
 *
 * prompt / state / continue / model 四个 POST/GET 端点共用同一前置；
 * 物删路径（purge）要走「已删行」本身，自己调 getPiSession，不经这里。
 */
export async function requireActivePiSession(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiSessionAdmin> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const session = await getPiSession(db, ownerUserId, id);
  if (!session) throw new AppError(PI_ERRORS.notFound, 404);
  if (session.deleting) throw new AppError(PI_ERRORS.purgeNeedsDelete, 409);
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
 * - 处理：`{reviewId, action: replace|discard|merge|keep_both}`（exactly-once，重复 → 409）
 */
export async function submitPiFactReviewHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
): Promise<PiFactReview | {resolved: true}> {
  const record = body as {reviewId?: unknown} | null;
  if (record && typeof record.reviewId === "string" && record.reviewId !== "") {
    const parsedResolve = piReviewResolveSchema.safeParse(body);
    if (!parsedResolve.success) throw new AppError(PI_ERRORS.invalidInput, 400);
    const resolved = await resolveFactReview(
      db, ownerUserId, record.reviewId, parsedResolve.data.action,
    );
    // null = 评审不存在或已被并发处理；不是规则特例的 TTL 过期，用独立键区分。
    if (!resolved) throw new AppError(PI_ERRORS.reviewResolved, 409);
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
    nextRunAt: toIso(next),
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
    nextRunAt = toIso(next);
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
  return fireRule(db, rule, ownerUserId, new Date(), randomShortUUID(), runner);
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

// ── 审计日志（pi_action_log）──────────────────────────────────

/** 非法筛选值按 400 拒：静默当成「不筛」会让调用方以为筛过了。 */
function pickFlag(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (!(PI_ACTION_FLAGS as readonly string[]).includes(raw)) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  return raw;
}

function pickSource(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (!(PI_ACTION_SOURCES as readonly string[]).includes(raw)) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  return raw;
}

export async function listPiActionLogsHandler(
  db: PiDb,
  ownerUserId: string,
  query: {
    flag?: string;
    source?: string;
    cursorWrittenAt?: string;
    cursorId?: string;
    limit?: string;
  },
): Promise<{entries: PiActionLog[]}> {
  return {
    entries: await listActionLogs(db, ownerUserId, {
      flag: pickFlag(query.flag),
      source: pickSource(query.source),
      cursorWrittenAt: query.cursorWrittenAt || undefined,
      cursorId: query.cursorId || undefined,
      limit: clampLimit(query.limit, 50),
    }),
  };
}

/** 回滚一次自动写；目标行已被改过则 409 `actionRollbackFailed`，重复调用回放首次结果。 */
export async function rollbackPiActionHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiRollbackResult> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  return rollbackAction(db, ownerUserId, id);
}

// ── 规则特例审批（pi_pending_action）──────────────────────────

export async function listPiPendingActionsHandler(
  db: PiDb,
  ownerUserId: string,
  query: {status?: string; limit?: string},
): Promise<{entries: PiPendingAction[]}> {
  let status = "pending";
  if (query.status !== undefined && query.status !== "") {
    if (!(PI_PENDING_ACTION_STATUSES as readonly string[]).includes(query.status)) {
      throw new AppError(PI_ERRORS.invalidInput, 400);
    }
    status = query.status;
  }
  return {
    entries: await listPendingActions(db, ownerUserId, {
      status,
      limit: clampLimit(query.limit, 50),
    }),
  };
}

export async function confirmPiPendingActionHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiConfirmResult> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  return confirmPendingAction(db, ownerUserId, id);
}

export async function cancelPiPendingActionHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{action: PiPendingAction; replayed: boolean}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  return cancelPendingAction(db, ownerUserId, id);
}

// ── 用量（pi_usage_daily）─────────────────────────────────────

const EMPTY_USAGE: Omit<PiUsageDay, "day"> = {
  aiRequests: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0, aiErrors: 0,
};

/** 今日 + 近 7 天；缺日补 0（不改库）。整个窗口无记录才 404 `usageMissing`。 */
export async function getPiUsageHandler(
  db: PiDb,
  ownerUserId: string,
): Promise<{today: PiUsageDay; days: PiUsageDay[]}> {
  const rows = await listUsageDays(db, ownerUserId, PI_USAGE_WINDOW_DAYS);
  if (rows.length === 0) throw new AppError(PI_ERRORS.usageMissing, 404);
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const days = usageWindow().map((day) => byDay.get(day) ?? {day, ...EMPTY_USAGE});
  // 今天没有记录但昨天有：仍要返回，否则「近 7 天」会被一条 404 全吞掉。
  const today = days.reduce((latest, day) => (day.day > latest.day ? day : latest));
  return {today, days};
}

/** 升序的日界窗口，末位是今天。 */
function usageWindow(): string[] {
  const days: string[] = [];
  for (let offset = PI_USAGE_WINDOW_DAYS - 1; offset >= 0; offset -= 1) {
    days.push(utcDay(new Date(Date.now() - offset * 86_400_000)));
  }
  return days;
}

// ── AI 提供商（pi_ai_provider，D7）────────────────────────────

/**
 * 写入前置校验：`base_url` 非安全 https → 400；启用态缺 Secret → 500。
 *
 * 两档的成因不同：URL 是用户填错（请求本身不合法），缺 Secret 是部署侧没配
 * （请求合法、运维问题），故状态码分开。停用路径不调本函数——见
 * `togglePiAiProviderHandler` 的注释。
 */
function assertProviderUsable(
  env: unknown,
  provider: {baseUrl: string; apiKeyRef: string},
  enabled: boolean,
): void {
  const defect = providerDefect(env, provider);
  if (defect === "base_url_not_https") {
    throw new AppError(PI_ERRORS.providerConfigInvalid, 400);
  }
  if (defect === "secret_missing" && enabled) {
    throw new AppError(PI_ERRORS.providerConfigInvalid, 500);
  }
}

export async function listPiAiProvidersHandler(
  db: PiDb,
  ownerUserId: string,
): Promise<{entries: PiAiProvider[]}> {
  return {entries: await listAiProviders(db, ownerUserId)};
}

export async function createPiAiProviderHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
  env: unknown,
): Promise<PiAiProvider> {
  const parsed = piAiProviderCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.providerConfigInvalid, 400);
  const enabled = parsed.data.enabled ?? true;
  assertProviderUsable(env, parsed.data, enabled);
  return createAiProvider(db, ownerUserId, randomShortUUID(), {
    ...parsed.data, enabled,
  });
}

export async function updatePiAiProviderHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  body: unknown,
  env: unknown,
): Promise<PiAiProvider> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piAiProviderUpdateSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new AppError(PI_ERRORS.providerConfigInvalid, 400);
  }
  const current = await getAiProvider(db, ownerUserId, id);
  if (!current) throw new AppError(PI_ERRORS.notFound, 404);
  const next = {
    baseUrl: parsed.data.baseUrl ?? current.baseUrl,
    apiKeyRef: parsed.data.apiKeyRef ?? current.apiKeyRef,
  };
  assertProviderUsable(env, next, parsed.data.enabled ?? current.enabled);
  const updated = await updateAiProvider(db, ownerUserId, id, parsed.data);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

export async function togglePiAiProviderHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  body: unknown,
  env: unknown,
): Promise<PiAiProvider> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piAiProviderToggleSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  const current = await getAiProvider(db, ownerUserId, id);
  if (!current) throw new AppError(PI_ERRORS.notFound, 404);
  // 停用不校验任何一项：Secret 被删、URL 被改坏的行也必须停得掉。
  if (parsed.data.enabled) assertProviderUsable(env, current, true);
  await toggleAiProvider(db, ownerUserId, id, parsed.data.enabled);
  const updated = await getAiProvider(db, ownerUserId, id);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

export async function deletePiAiProviderHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await deleteAiProvider(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}
