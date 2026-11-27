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
  PI_AUDIT_FILTER_TEXT_MAX,
  PI_NOTIFICATION_PAGE_SIZE,
  PI_NOTIFICATION_PAGE_SIZE_MAX,
  PI_PENDING_ACTION_STATUSES,
  PI_USAGE_WINDOW_DAYS,
  isPiAuditTargetTable,
  piAiProviderCreateSchema,
  piAiProviderToggleSchema,
  piAiProviderUpdateSchema,
  piFactCorrectSchema,
  piFactCreateSchema,
  piFactReviewCreateSchema,
  piReviewResolveSchema,
  piFactUpdateSchema,
  piNoteCreateSchema,
  piNoteOverwriteSchema,
  piNoteUpdateSchema,
  piNotificationReadSchema,
  piProjectCreateSchema,
  piProjectUpdateSchema,
  type PiProject,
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
  PiModelOption,
  PiNote,
  PiNotification,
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
  createProject,
  createRule,
  createTask,
  deleteAiProvider,
  deleteFact,
  deleteNote,
  deleteProject,
  deletePiSession,
  deleteRule,
  deleteTask,
  getAiProvider,
  getFact,
  getNote,
  getProject,
  getPiSession,
  getRule,
  getTask,
  listAiProviders,
  listFactReviews,
  listFacts,
  listNotes,
  listProjects,
  listRuleRunsPage,
  listRules,
  listNotifications,
  countUnreadNotifications,
  markNotificationsRead,
  deleteNotification,
  listTasks,
  loadPiSessions,
  resolveFactReview,
  searchNotes,
  toggleAiProvider,
  touchPiSessionOperation,
  updateAiProvider,
  updateFact,
  updateNote,
  overwriteNote,
  updateProject,
  updatePiSession,
  updateRule,
  updateTask,
  listUsageDays,
  toIso,
  utcDay,
} from "./store";
import {listModelChoices, providerDefect} from "./providers";
import {encryptProviderKey, type ProviderKeyEnv} from "./key-crypto";
import {listActionLogs} from "./action-log";
import {
  cancelPendingAction,
  confirmPendingAction,
  listPendingActions,
  type PiConfirmResult,
} from "./pending-actions";
import {fireRule, type PiAgentPromptRunner, type PiExecutorRunner, type PiFireResult} from "./scheduling";
import {computeNextRun, parseSchedule, tzOffsetMinutes, PI_TIMEZONE} from "@/shared/PiSchedule";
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
 * 端点层的会话守卫：不存在 404。
 *
 * prompt / state / continue / model 四个端点共用同一前置。
 */
export async function requireActivePiSession(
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

/** 物理删除会话行（ADR-0080）。调用方须先 destroyStorage 清 DO 存储，再删 D1 行。 */
export async function deletePiSessionHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await deletePiSession(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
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

/** 物理删除事实（连同其评审行，见 store.deleteFact；ADR-0080）。 */
export async function deletePiFactHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await deleteFact(db, ownerUserId, id);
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

/** 整段覆盖正文（ADR-0085）；空串允许（清空），404/400 语义与追加一致。 */
export async function overwritePiNoteHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  body: unknown,
): Promise<PiNote> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piNoteOverwriteSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  const result = await overwriteNote(db, ownerUserId, id, parsed.data);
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
  const ok = await deleteNote(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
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

// ── 项目（ADR-0085）──────────────────────────────────────────

export async function listPiProjectsHandler(db: PiDb, ownerUserId: string): Promise<{entries: PiProject[]}> {
  return {entries: await listProjects(db, ownerUserId)};
}

export async function createPiProjectHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
): Promise<PiProject> {
  const parsed = piProjectCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  return createProject(db, ownerUserId, randomShortUUID(), parsed.data);
}

export async function getPiProjectHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<PiProject> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const project = await getProject(db, ownerUserId, id);
  if (!project) throw new AppError(PI_ERRORS.notFound, 404);
  return project;
}

export async function updatePiProjectHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  body: unknown,
): Promise<PiProject> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piProjectUpdateSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const result = await updateProject(db, ownerUserId, id, parsed.data);
  if (result.kind === "not_found") throw new AppError(PI_ERRORS.notFound, 404);
  return result.project;
}

export async function deletePiProjectHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await deleteProject(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}

/** 列表 limit 统一夹到 [1, 200]，非法值回落默认，不因参数畸形抛 500。 */
function clampLimit(raw: string | undefined, fallback: number, max = 200): number {
  const parsed = Number(raw ?? "");
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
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
  // 已完成任务不可退回：与前端约束（PiTaskTab 行尾完成按钮 + 编辑器强制 done）同一条产品规则，
  // 在唯一写入口拦下，避免 curl 直发 {"status":"todo"} 绕过 UI 撤掉已完成标记。
  // 冗余写 status:"done"（目标 == 当前）与改非状态字段仍放行。
  if (parsed.data.status !== undefined && parsed.data.status !== "done") {
    const current = await getTask(db, ownerUserId, id);
    if (current?.status === "done") {
      throw new AppError(PI_ERRORS.invalidInput, 400);
    }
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
  const ok = await deleteTask(db, ownerUserId, id);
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
 *
 * `digest` 额外校验时区：摘要要按「规则所在时区的当天」聚合，时区不认识就没法
 * 算一天从几点开始。`every` 类型不依赖时区，故不拦。
 */
export async function createPiRuleHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
): Promise<PiRule> {
  const parsed = piRuleCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  const kind = parsed.data.kind ?? "reminder";
  const timezone = parsed.data.timezone ?? PI_TIMEZONE;
  // 目标双形态互斥（ADR-0090 D3）：不能同时「认领已有任务」又「按模板建任务」。
  // 互斥校验放在 handler 这一层：store 收到脏参数只能猜一个，猜就是静默吞错。
  // 按非 null 判：显式传 null 表示「不用这一项」，不算冲突。
  if (parsed.data.template != null && parsed.data.linkedTaskId != null) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  if (kind === "digest" && tzOffsetMinutes(timezone) === null) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const next = computeNextRun(parsed.data.scheduleSpec, timezone, new Date());
  if (!next) throw new AppError(PI_ERRORS.invalidInput, 400);
  return createRule(db, ownerUserId, randomShortUUID(), {
    ...parsed.data,
    timezone,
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

/**
 * 改规则：只有**本次真的改了** schedule_spec / timezone，或把规则从关变开，
 * 才重算 next_run_at（D11）。
 *
 * 原条件是 `parsed.data.scheduleSpec !== undefined || ... || enabled`，其中 `enabled`
 * 是**合并后的当前值**而非「本次是否改了」，于是任何一次编辑只要规则原本开着就重算：
 * - `every:N` 规则被改名 → 相位重置，下一次从「现在」重新起算；
 * - 已过期的 `once` 规则被改名 → `computeNextRun` 返回 null → 400，改名永远失败。
 */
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
  // 目标双形态互斥（ADR-0090 D3）：null 表示「清掉该项」，不算冲突，故按非 null 判。
  if (parsed.data.template != null && parsed.data.linkedTaskId != null) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const scheduleSpec = parsed.data.scheduleSpec ?? current.scheduleSpec;
  const timezone = parsed.data.timezone ?? current.timezone;
  const kind = parsed.data.kind ?? current.kind;
  const scheduleChanged = parsed.data.scheduleSpec !== undefined || parsed.data.timezone !== undefined;
  const enablingNow = parsed.data.enabled === true && !current.enabled;

  let nextRunAt = current.nextRunAt;
  if (scheduleChanged || enablingNow) {
    if (kind === "digest" && tzOffsetMinutes(timezone) === null) {
      throw new AppError(PI_ERRORS.invalidInput, 400);
    }
    const schedule = parseSchedule(scheduleSpec);
    if (!schedule) throw new AppError(PI_ERRORS.invalidInput, 400);
    if (schedule.kind === "once") {
      // 一次性提醒已过期就没有下一次；重算只能返回 null，不能当成「spec 非法」。
      const at = Date.parse(schedule.at);
      if (at <= Date.now()) throw new AppError(PI_ERRORS.invalidInput, 400);
      nextRunAt = toIso(new Date(at));
    } else {
      const next = computeNextRun(scheduleSpec, timezone, new Date());
      if (!next) throw new AppError(PI_ERRORS.invalidInput, 400);
      nextRunAt = toIso(next);
    }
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
  const ok = await deleteRule(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}

/**
 * 手动触发一次：立即执行并返回执行结果（不等 cron）。
 *
 * `executorRunner` 与 `runner` 一样由调用方注入：端点用与 cron 相同的工厂构造，
 * 否则执行器规则走「立即执行」时必抛 `executor runner not wired by the caller`。
 */
export async function runPiRuleHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
  runner?: PiAgentPromptRunner,
  executorRunner?: PiExecutorRunner,
): Promise<PiFireResult> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const rule = await getRule(db, ownerUserId, id);
  if (!rule) throw new AppError(PI_ERRORS.notFound, 404);
  return fireRule(db, rule, ownerUserId, new Date(), randomShortUUID(), runner, executorRunner);
}

/**
 * 解析 keyset 游标 `"<排序时间>,<id>"`。
 *
 * 逗号作分隔符：`started_at` / `created_at` 是 `YYYY-MM-DD HH:MM:SS`，
 * 内部只有空格与冒号，不含逗号，切分无歧义。缺任一段按 400 拒（静默当「没游标」
 * 会让调用方分页永远从第一页开始，看不出错）。
 */
function parseCursor(raw: string | undefined): {time: string; id: string} | null {
  if (raw === undefined || raw === "") return null;
  const index = raw.lastIndexOf(",");
  if (index <= 0 || index === raw.length - 1) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  return {time: raw.slice(0, index), id: raw.slice(index + 1)};
}

export async function listPiRuleRunsHandler(
  db: PiDb,
  ownerUserId: string,
  query: {ruleId?: string; limit?: string; before?: string},
): Promise<{entries: PiRuleRun[]; hasMore: boolean}> {
  const cursor = parseCursor(query.before);
  return listRuleRunsPage(
    db,
    ownerUserId,
    query.ruleId,
    clampLimit(query.limit, 50),
    cursor ? {startedAt: cursor.time, id: cursor.id} : null,
  );
}

// ── 通知中心（pi_notification）────────────────────────────────

/**
 * 通知列表 + 未读数。
 *
 * 两者必须同一次请求返回：铃铛角标与弹窗列表分两次查会出现「角标 3、列表 2」。
 */
export async function listPiNotificationsHandler(
  db: PiDb,
  ownerUserId: string,
  query: {limit?: string; before?: string},
): Promise<{entries: PiNotification[]; unread: number; hasMore: boolean}> {
  const cursor = parseCursor(query.before);
  return listNotifications(
    db,
    ownerUserId,
    clampLimit(query.limit, PI_NOTIFICATION_PAGE_SIZE, PI_NOTIFICATION_PAGE_SIZE_MAX),
    cursor ? {createdAt: cursor.time, id: cursor.id} : null,
  );
}

/**
 * 标记已读：`{id}` 单条，`{all:true}` 全部。只动当前账号的行。
 *
 * 返回 `unread` 是**全量**未读数（`COUNT(*)`，走 `pi_notification_unread` 覆盖索引）。
 * 前端不能拿「已加载的这 50 条里还剩几条未读」当角标 —— 未读 500 条时那会显示 49。
 */
export async function readPiNotificationsHandler(
  db: PiDb,
  ownerUserId: string,
  body: unknown,
): Promise<{updated: number; unread: number}> {
  const parsed = piNotificationReadSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  const updated = "all" in parsed.data
    ? await markNotificationsRead(db, ownerUserId, null)
    : await markNotificationsRead(db, ownerUserId, parsed.data.id);
  return {updated, unread: await countUnreadNotifications(db, ownerUserId)};
}

export async function deletePiNotificationHandler(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<{deleted: true; unread: number}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await deleteNotification(db, ownerUserId, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true, unread: await countUnreadNotifications(db, ownerUserId)};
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

/** 有界文本筛选：trim 后空串当未传，超长截到上限（关键词/工具名/账号 id）。 */
function pickBounded(raw: string | undefined, max: number): string | undefined {
  const value = (raw ?? "").trim();
  return value === "" ? undefined : value.slice(0, max);
}

/** 目标表筛选：只收白名单 4 张，别的一律 400（不接受任意表名进 SQL）。 */
function pickTargetTable(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (!isPiAuditTargetTable(raw)) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  return raw;
}

/**
 * 日期边界：`YYYY-MM-DD` 或 `YYYY-MM-DD HH:MM(:SS)`，`T` 分隔归一成空格（库内 T19 用空格）。
 * 分钟精度补 `:00`，终点值长度统一到 19 位，字典序比较才和库内值同形态。别的形态一律 400。
 */
function pickDayBoundary(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === "") return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2})(:\d{2})?)?$/.exec(raw.replace("T", " "));
  if (!match) throw new AppError(PI_ERRORS.invalidInput, 400);
  const [, day, hourMinute, second] = match;
  return hourMinute === undefined ? (day as string) : `${day} ${hourMinute}${second ?? ":00"}`;
}

/**
 * 审计流水（ADR-0095 D2）：管理员全量视图，不按 owner 过滤。
 * 六个筛选维度 + 操作人收窄都在 store 层拼参数，这里只校验形态。
 */
export async function listPiActionLogsHandler(
  db: PiDb,
  query: {
    flag?: string;
    source?: string;
    tool?: string;
    targetTable?: string;
    ownerUserId?: string;
    from?: string;
    to?: string;
    keyword?: string;
    cursorWrittenAt?: string;
    cursorId?: string;
    limit?: string;
  },
): Promise<{entries: PiActionLog[]}> {
  return {
    entries: await listActionLogs(db, {
      flag: pickFlag(query.flag),
      source: pickSource(query.source),
      tool: pickBounded(query.tool, PI_AUDIT_FILTER_TEXT_MAX),
      targetTable: pickTargetTable(query.targetTable),
      ownerUserId: pickBounded(query.ownerUserId, PI_AUDIT_FILTER_TEXT_MAX),
      from: pickDayBoundary(query.from),
      to: pickDayBoundary(query.to),
      keyword: pickBounded(query.keyword, PI_AUDIT_FILTER_TEXT_MAX),
      cursorWrittenAt: query.cursorWrittenAt || undefined,
      cursorId: query.cursorId || undefined,
      limit: clampLimit(query.limit, 50),
    }),
  };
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
 * 写入前置校验（ADR-0082）：`base_url` 非安全 https → 400；启用态缺/坏 key → 500。
 *
 * 两档的成因不同：URL 是用户填错（请求本身不合法），缺 key 是配置侧没填
 * （请求合法、配置问题），故状态码分开。停用路径不调本函数——见
 * `togglePiAiProviderHandler` 的注释。
 *
 * `cipherOverride` = 本次请求新加密的密文；未换 key 的更新传 `undefined`，
 * 由判据按行 id 查库里现存密文。
 */
async function assertProviderUsable(
  db: PiDb,
  env: ProviderKeyEnv,
  provider: {id: string; baseUrl: string; cipherOverride?: string | null},
  enabled: boolean,
): Promise<void> {
  const defect = await providerDefect(db, env, provider);
  if (defect === "base_url_not_https") {
    throw new AppError(PI_ERRORS.providerConfigInvalid, 400);
  }
  if ((defect === "key_cipher_missing" || defect === "key_cipher_unreadable") && enabled) {
    throw new AppError(PI_ERRORS.providerConfigInvalid, 500);
  }
}

/** 全站 provider 列表（配置类实体，不按账号隔离）。 */
export async function listPiAiProvidersHandler(
  db: PiDb,
): Promise<{entries: PiAiProvider[]}> {
  return {entries: await listAiProviders(db)};
}

/** 对话页模型下拉：Workers AI 默认 + 启用的第三方（全站共享，坏行已过滤）。 */
export async function listPiModelOptionsHandler(
  db: PiDb,
  env: Env,
): Promise<{entries: PiModelOption[]}> {
  return {entries: await listModelChoices(db, env)};
}

/** `createdBy` 只作创建者审计写进 `owner_user_id`，不参与读取过滤。 */
export async function createPiAiProviderHandler(
  db: PiDb,
  createdBy: string,
  body: unknown,
  env: ProviderKeyEnv,
): Promise<PiAiProvider> {
  const parsed = piAiProviderCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.providerConfigInvalid, 400);
  const enabled = parsed.data.enabled ?? true;
  // 明文只在写请求体里出现：立即加密，cipher 入库、hint 回显，明文不落任何位置。
  const key = parsed.data.apiKey
    ? await encryptProviderKey(env, parsed.data.apiKey)
    : null;
  const id = randomShortUUID();
  await assertProviderUsable(db, env, {
    id,
    baseUrl: parsed.data.baseUrl,
    cipherOverride: key?.cipher ?? null,
  }, enabled);
  return createAiProvider(db, createdBy, id, {
    name: parsed.data.name,
    baseUrl: parsed.data.baseUrl,
    modelId: parsed.data.modelId,
    apiType: parsed.data.apiType,
    apiKeyRef: parsed.data.apiKeyRef ?? "",
    priority: parsed.data.priority,
    enabled,
    cipher: key?.cipher ?? null,
    apiKeyHint: key?.hint ?? "",
  });
}

export async function updatePiAiProviderHandler(
  db: PiDb,
  id: string,
  body: unknown,
  env: ProviderKeyEnv,
): Promise<PiAiProvider> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piAiProviderUpdateSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new AppError(PI_ERRORS.providerConfigInvalid, 400);
  }
  const current = await getAiProvider(db, id);
  if (!current) throw new AppError(PI_ERRORS.notFound, 404);
  // 换 key 才重算密文；未传 apiKey 时 cipherOverride=undefined，判据查库里现存密文。
  const key = parsed.data.apiKey
    ? await encryptProviderKey(env, parsed.data.apiKey)
    : null;
  const nextEnabled = parsed.data.enabled ?? current.enabled;
  await assertProviderUsable(db, env, {
    id,
    baseUrl: parsed.data.baseUrl ?? current.baseUrl,
    cipherOverride: key === null ? undefined : key.cipher,
  }, nextEnabled);
  const updated = await updateAiProvider(db, id, {
    name: parsed.data.name,
    baseUrl: parsed.data.baseUrl,
    modelId: parsed.data.modelId,
    apiType: parsed.data.apiType,
    apiKeyRef: parsed.data.apiKeyRef,
    priority: parsed.data.priority,
    enabled: parsed.data.enabled,
    cipher: key?.cipher,
    apiKeyHint: key?.hint,
  });
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

export async function togglePiAiProviderHandler(
  db: PiDb,
  id: string,
  body: unknown,
  env: ProviderKeyEnv,
): Promise<PiAiProvider> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piAiProviderToggleSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  const current = await getAiProvider(db, id);
  if (!current) throw new AppError(PI_ERRORS.notFound, 404);
  // 停用不校验任何一项：key 被删、URL 被改坏的行也必须停得掉。
  // 启用时按行 id 查库里现存密文校验（cipherOverride 不传）。
  if (parsed.data.enabled) {
    await assertProviderUsable(db, env, {id, baseUrl: current.baseUrl}, true);
  }
  await toggleAiProvider(db, id, parsed.data.enabled);
  const updated = await getAiProvider(db, id);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

export async function deletePiAiProviderHandler(
  db: PiDb,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const ok = await deleteAiProvider(db, id);
  if (!ok) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}
