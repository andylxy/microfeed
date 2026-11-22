/**
 * 独立「Pi 助手」模块（ADR-0077）的 D1 纯读写层。
 *
 * 只碰 `pi_*` 表，不 import env；DO 内的 transcript/inbox/tasks 由 Pi Durable
 * 自己的 SQLite 承载，两库物理隔离、互不 join（ADR-0077 D1）。
 * 个人数据表的查询必带 `owner_user_id = ?`（账号隔离，安全边界 §11）；
 * `pi_ai_provider` 是全站共享配置（ADR-0079），不在此列。
 * 时间只用 nowIso()（UTC 秒精度），不混 CURRENT_TIMESTAMP。
 */

import type {
  PiAiProvider,
  PiDb,
  PiDbPreparedStatement,
  PiFact,
  PiFactReview,
  PiNote,
  PiNotification,
  PiRule,
  PiRuleRun,
  PiSessionAdmin,
  PiSessionInput,
  PiTask,
  PiUsageDay,
} from "./types";
import type {
  PiAiApiType,
  PiCompletionCriteria,
  PiExecutorTarget,
  PiFactReviewAction,
  PiFactStatus,
  PiNotificationStatus,
  PiProject,
  PiRuleKind,
  PiRuleLastStatus,
  PiTaskPriority,
  PiTaskStatus,
  PiTaskTemplate,
  PiTaskTemplatePeriod,
} from "@/shared/Pi";
import {
  PI_DO_NAME_PREFIX,
  PI_FACT_CONTENT_MAX,
  PI_MEMORY_MAX_FACTS,
  PI_NOTE_CONTENT_MAX,
  PI_NOTE_TAGS_MAX,
  PI_NOTIFICATION_KEEP,
  PI_PROJECT_STATUSES,
  PI_RULE_DUE_LIMIT,
  PI_RULE_KINDS,
  PI_RULE_RUN_KEEP_GLOBAL,
  PI_RULE_RUN_KEEP_PER_RULE,
  PI_TASK_PRIORITIES,
  PI_TASK_PRIORITY_VALUE,
  PI_TASK_TEMPLATE_PERIODS,
  piTaskPriorityFromDb,
} from "@/shared/Pi";
import {PI_FACT_FTS_TABLE, PI_NOTE_FTS_TABLE, toFtsPhrase} from "@/shared/ItemSearchSql";
import {PI_TIMEZONE} from "@/shared/PiSchedule";
import {nowIso, toDayKey, toIso} from "@/shared/DateTime";

/** 行解码共用的两个取值函数：`action-log` / `pending-actions` 也 import 这里。 */
export function asText(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export function nullableText(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value);
  return s === "" ? null : s;
}

/** 写库时间格式（`T19`，ADR-0088）定义在 `@/shared/DateTime`，这里 re-export
 *  以便 `action-log` / `pending-actions` / `PiAssistant` / `tools` 的既有
 *  `from "./store"` 引用路径不变。 */
export {nowIso, toIso};

function rowToSession(row: Record<string, unknown>): PiSessionAdmin {
  return {
    id: asText(row.id),
    doName: asText(row.do_name),
    title: asText(row.title),
    modelId: nullableText(row.model_id),
    lastOperationId: nullableText(row.last_operation_id),
    transcriptEpoch: Number(row.transcript_epoch ?? 0),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  };
}

/** 会话列表：按 updated_at DESC, id DESC keyset（禁 OFFSET）。
 *  d1scan:ignore 走 pi_session_owner (owner_user_id, updated_at, id) 前缀索引，点查账号行，无大表全扫。 */
export async function loadPiSessions(
  db: PiDb,
  ownerUserId: string,
  limit = 50,
  cursor?: {updatedAt: string; id: string},
): Promise<PiSessionAdmin[]> {
  const sql = cursor
    ? "SELECT * FROM pi_session WHERE owner_user_id = ? AND (updated_at, id) < (?, ?) ORDER BY updated_at DESC, id DESC LIMIT ?"
    : "SELECT * FROM pi_session WHERE owner_user_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?";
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
    "INSERT INTO pi_session (id, owner_user_id, title, do_name, model_id, transcript_epoch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(id, ownerUserId, input.title ?? "", doName, modelId, transcriptEpoch, now, now).run();
  return {
    id, doName, title: input.title ?? "", modelId, lastOperationId: null,
    transcriptEpoch, createdAt: now, updatedAt: now,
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

/** 物理删除单行（ADR-0080：Pi 全模块取消软删除）。0 行 = 不存在，handler 抛 404。 */
export async function deletePiSession(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const result = await db.prepare(
    "DELETE FROM pi_session WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).run();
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
    ? "SELECT * FROM pi_fact WHERE owner_user_id = ? AND status = ? AND (updated_at, id) < (?, ?) ORDER BY updated_at DESC, id DESC LIMIT ?"
    : "SELECT * FROM pi_fact WHERE owner_user_id = ? AND status = ? ORDER BY updated_at DESC, id DESC LIMIT ?";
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
    "SELECT * FROM pi_fact WHERE owner_user_id = ? AND id = ?",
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
      "UPDATE pi_fact SET status = 'historical', superseded_by = ?, valid_until = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active'",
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
    "UPDATE pi_fact SET status = 'historical', superseded_by = ?, valid_until = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active'",
  ).bind(supersededBy, now, now, ownerUserId, factId).run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * 物理删除事实 + 指向它的评审行（ADR-0080）。评审表无外键，单 batch 一起删，
 * 避免留下指向已消失 fact 的孤儿行。
 */
export async function deleteFact(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const results = await db.batch([
    db.prepare(
      "DELETE FROM pi_fact_review WHERE owner_user_id = ? AND (fact_id = ? OR other_id = ?)",
    ).bind(ownerUserId, id, id),
    db.prepare("DELETE FROM pi_fact WHERE owner_user_id = ? AND id = ?").bind(ownerUserId, id),
  ]);
  return (results[1]?.meta?.changes ?? 0) > 0;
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
 * - `discard`：物理删掉 other，fact 保持 active；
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
      "SELECT content FROM pi_fact WHERE owner_user_id = ? AND id = ? AND status = 'active'",
    ).bind(ownerUserId, review.factId).first() as {content: unknown} | null;
    const otherRow = await db.prepare(
      "SELECT content FROM pi_fact WHERE owner_user_id = ? AND id = ? AND status = 'active'",
    ).bind(ownerUserId, review.otherId).first() as {content: unknown} | null;
    if (!factRow || !otherRow) return null;
    mergedSource = {fact: asText(factRow.content), other: asText(otherRow.content)};
    claimSql +=
      " AND EXISTS (SELECT 1 FROM pi_fact WHERE owner_user_id = ? AND id = ? AND content IS ? AND status = 'active')" +
      " AND EXISTS (SELECT 1 FROM pi_fact WHERE owner_user_id = ? AND id = ? AND content IS ? AND status = 'active')";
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
        "UPDATE pi_fact SET status = 'historical', superseded_by = ?, valid_until = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active'",
      ).bind(review.otherId, now, now, ownerUserId, review.factId),
    );
  } else if (action === "discard") {
    // 丢弃 = 物理删掉被丢弃的那条事实（连同指向它的评审行，保留当前这条）。
    statements.push(
      db.prepare(
        "DELETE FROM pi_fact_review WHERE owner_user_id = ? AND (fact_id = ? OR other_id = ?) AND id <> ?",
      ).bind(ownerUserId, review.otherId, review.otherId, review.id),
      db.prepare(
        "DELETE FROM pi_fact WHERE owner_user_id = ? AND id = ? AND status = 'active'",
      ).bind(ownerUserId, review.otherId),
    );
  } else if (action === "merge" && mergedSource) {
    // 拼串后截断到单条正文上限，避免合并结果越过 2000 校验面。
    const merged = `${mergedSource.fact}\n${mergedSource.other}`
      .slice(0, PI_FACT_CONTENT_MAX);
    statements.push(
      db.prepare(
        "UPDATE pi_fact SET content = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active'",
      ).bind(merged, now, ownerUserId, review.factId),
      db.prepare(
        "UPDATE pi_fact SET status = 'historical', superseded_by = ?, valid_until = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND status = 'active'",
      ).bind(review.factId, now, now, ownerUserId, review.otherId),
    );
  }

  const results = await db.batch(statements);
  if ((results[0]?.meta?.changes ?? 0) === 0) return null;
  return {...review, resolvedAt: now};
}

// ── 笔记（pi_note）───────────────────────────────────────────

/** ext1 存标签 id JSON 数组（ADR-0086）；缺列/坏 JSON/超限一律回落安全值。 */
function parseNoteTags(raw: unknown): string[] {
  if (typeof raw !== "string" || raw === "") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && item !== "")
      .slice(0, PI_NOTE_TAGS_MAX);
  } catch {
    return [];
  }
}

/** 标签 id 列表序列化进 ext1；空数组存空串（与「无标签」一致，便于排查）。 */
function serializeNoteTags(tags: string[] | undefined): string {
  if (!tags || tags.length === 0) return "";
  return JSON.stringify(tags.slice(0, PI_NOTE_TAGS_MAX));
}

// ── ADR-0089 / ADR-0090 执行器 ext 列映射 ────────────────────
// pi_rule.ext1 = 执行器目标：claim { taskId }（Phase 1 认领已有任务）
//                / template { template:{...} }（Phase 2 按模板建任务）。
// pi_rule.ext2 = 完成判据：manual / duePassed / checklistComplete（ADR-0090 D1，全确定性）。
// pi_task.ext1 = 来源规则 id（可追溯；人手建为空）。
// pi_task.ext2 = 自动完成开关（'1' = 允许，缺省/其它 = 不允许——安全总闸）。
// pi_task.ext3 = 幂等键 `<ruleId>:<periodKey>`（规则按模板建任务时写；人手建为空）。
// 缺列 / 坏 JSON / 越界一律回落安全值，绝不因脏数据让规则或任务读不出来。

/** 规则 ext1 → 执行器目标；未绑定 / 坏 JSON 回落 null。兼容 Phase 1 无 mode 的老数据。 */
function parseExecutorTarget(raw: unknown): PiExecutorTarget | null {
  if (typeof raw !== "string" || raw === "") return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object") return null;
    const record = parsed as {taskId?: unknown; template?: unknown};
    // template 分支优先：两者同时存在只可能来自绕过 handler 校验的写入，读时按 template 解释。
    const template = parseTaskTemplate(record.template);
    if (template !== null) return {mode: "template", template};
    const taskId = record.taskId;
    return typeof taskId === "string" && taskId !== "" ? {mode: "claim", taskId} : null;
  } catch {
    return null;
  }
}

/**
 * 模板 JSON → `PiTaskTemplate`；缺 title / period 非法 / `autoCompletable` 非布尔一律回落 null。
 *
 * `autoCompletable` 要求显式布尔（ADR-0090 G4）：建出来的任务能不能被自动标 done
 * 不能靠缺省猜，缺失就当模板无效、规则解析成「无目标」走 G1-a 闸门 skip（安全方向）。
 */
function parseTaskTemplate(raw: unknown): PiTaskTemplate | null {
  if (raw === null || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (title === "") return null;
  const period = record.period;
  if (!PI_TASK_TEMPLATE_PERIODS.includes(period as PiTaskTemplatePeriod)) return null;
  if (typeof record.autoCompletable !== "boolean") return null;
  const template: PiTaskTemplate = {
    title,
    period: period as PiTaskTemplatePeriod,
    autoCompletable: record.autoCompletable,
  };
  if (typeof record.description === "string") template.description = record.description;
  if (PI_TASK_PRIORITIES.includes(record.priority as PiTaskPriority)) {
    template.priority = record.priority as PiTaskPriority;
  }
  if (typeof record.projectKey === "string") template.projectKey = record.projectKey;
  if (
    typeof record.dueInDays === "number"
    && Number.isInteger(record.dueInDays)
    && record.dueInDays >= 0
  ) {
    template.dueInDays = record.dueInDays;
  }
  return template;
}

/** 执行器目标序列化进规则 ext1；null 存空串（与「未绑定」一致，便于排查）。 */
function serializeExecutorTarget(target: PiExecutorTarget | null | undefined): string {
  if (!target) return "";
  if (target.mode === "claim") return JSON.stringify({taskId: target.taskId});
  return JSON.stringify({template: serializeTaskTemplate(target.template)});
}

/** 模板 → 落库形状：只写有值的字段，JSON 里不堆 undefined / null。 */
function serializeTaskTemplate(template: PiTaskTemplate): Record<string, unknown> {
  const out: Record<string, unknown> = {
    title: template.title,
    period: template.period,
    autoCompletable: template.autoCompletable,
  };
  if (template.description !== undefined) out.description = template.description;
  if (template.priority !== undefined) out.priority = template.priority;
  if (template.projectKey !== undefined) out.projectKey = template.projectKey;
  if (template.dueInDays !== undefined) out.dueInDays = template.dueInDays;
  return out;
}

/**
 * 规则 ext2 → completionCriteria；坏 JSON / 未知 type 回落 null。
 * 三种确定性判据（ADR-0090 D1）：manual / duePassed / checklistComplete。
 */
function parseCompletionCriteria(raw: unknown): PiCompletionCriteria | null {
  if (typeof raw !== "string" || raw === "") return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object") return null;
    const type = (parsed as {type?: unknown}).type;
    if (type === "manual" || type === "duePassed" || type === "checklistComplete") {
      return {type};
    }
    return null;
  } catch {
    return null;
  }
}

/** completionCriteria 序列化进规则 ext2；null 存空串。 */
function serializeCompletionCriteria(criteria: PiCompletionCriteria | null | undefined): string {
  if (!criteria) return "";
  return JSON.stringify(criteria);
}

/** 规则字段对 → 执行器目标（template 优先，两者都空则无目标）。 */
function executorTargetOf(
  linkedTaskId: string | null,
  template: PiTaskTemplate | null,
): PiExecutorTarget | null {
  if (template !== null) return {mode: "template", template};
  if (linkedTaskId !== null) return {mode: "claim", taskId: linkedTaskId};
  return null;
}

/** 任务 ext1 → sourceRuleId；人手建（空串 / 坏值）回落 null。 */
function parseTaskSourceRuleId(raw: unknown): string | null {
  if (typeof raw !== "string" || raw === "") return null;
  return raw;
}

/** 任务 ext2 → autoCompletable；只有显式 '1' 才允许（缺省 = 不允许，安全总闸）。 */
function parseAutoCompletable(raw: unknown): boolean {
  return typeof raw === "string" && raw === "1";
}

/** autoCompletable 序列化进任务 ext2；false 存空串。 */
function serializeAutoCompletable(autoCompletable: boolean): string {
  return autoCompletable ? "1" : "";
}

/** 任务 ext3 → 幂等键；空串 / NULL 回落 null。 */
function parseIdempotencyKey(raw: unknown): string | null {
  if (typeof raw !== "string" || raw === "") return null;
  return raw;
}

/**
 * 幂等键序列化进任务 ext3。
 *
 * `null` 必须落 **NULL**：迁移 0214 的唯一索引是**全量**索引（不带宽 WHERE，
 * 否则 `WHERE ext3 = ?` 会退化成全表扫描，2026-11-22 EQP 实测）。SQLite 唯一索引不对 NULL
 * 施加唯一约束，所以人手建的任务（都无幂等键）可以多条共存；若写成空串则会互相冲突。
 */
function serializeIdempotencyKey(key: string | null | undefined): string | null {
  return key ?? null;
}

function rowToNote(row: Record<string, unknown>): PiNote {
  return {
    id: asText(row.id),
    title: asText(row.title),
    content: asText(row.content),
    projectKey: asText(row.project_key),
    updateNote: asText(row.update_note),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
    tags: parseNoteTags(row.ext1),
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
  const clauses = ["owner_user_id = ?"];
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
    "SELECT * FROM pi_note WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).first();
  return row ? rowToNote(row) : null;
}

export async function createNote(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: {title?: string; content?: string; projectKey?: string; tags?: string[]},
): Promise<PiNote> {
  const now = nowIso();
  const tags = serializeNoteTags(input.tags);
  await db.prepare(
    "INSERT INTO pi_note (id, owner_user_id, title, content, project_key, ext1, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(id, ownerUserId, input.title ?? "", input.content ?? "", input.projectKey ?? "", tags, now, now).run();
  return {
    id, title: input.title ?? "", content: input.content ?? "",
    projectKey: input.projectKey ?? "", updateNote: "",
    createdAt: now, updatedAt: now,
    tags: parseNoteTags(tags),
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
  patch: {title?: string; content?: string; updateNote?: string; projectKey?: string; tags?: string[]},
): Promise<{kind: "ok"; note: PiNote} | {kind: "too_long"} | {kind: "not_found"}> {
  const current = await getNote(db, ownerUserId, id);
  if (!current) return {kind: "not_found"};
  const title = patch.title === undefined ? current.title : patch.title;
  const projectKey = patch.projectKey === undefined ? current.projectKey : patch.projectKey;
  const updateNoteText = patch.updateNote === undefined ? current.updateNote : patch.updateNote;
  const tags = patch.tags === undefined ? current.tags : patch.tags;
  const tagsJson = serializeNoteTags(tags);
  const now = nowIso();
  if (patch.content === undefined) {
    await db.prepare(
      "UPDATE pi_note SET title = ?, project_key = ?, update_note = ?, ext1 = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
    ).bind(title, projectKey, updateNoteText, tagsJson, now, ownerUserId, id).run();
    return {
      kind: "ok",
      note: {...current, title, projectKey, updateNote: updateNoteText, tags, updatedAt: now},
    };
  }
  const separator = current.content === "" ? "" : "\n";
  const result = await db.prepare(
    "UPDATE pi_note SET content = content || ? || ?, title = ?, project_key = ?, update_note = ?, ext1 = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND length(content) + length(?) + ? <= ?",
  ).bind(
    separator, patch.content, title, projectKey, updateNoteText, tagsJson, now,
    ownerUserId, id, separator, patch.content.length, PI_NOTE_CONTENT_MAX,
  ).run();
  if ((result.meta?.changes ?? 0) === 0) return {kind: "too_long"};
  return {
    kind: "ok",
    note: {
      ...current, title, projectKey, updateNote: updateNoteText, tags,
      content: `${current.content}${separator}${patch.content}`, updatedAt: now,
    },
  };
}

/**
 * 整段覆盖正文（ADR-0085）。与 updateNote 的追加语义分开：content 直接写新值、
 * 允许空串清空。库内判新值长度 ≤ PI_NOTE_CONTENT_MAX，超限 0 行命中 → 'too_long'。
 * 标题缺省沿用现值；空标题由调用方兜底（talorys 存 "Untitled"）。
 */
export async function overwriteNote(
  db: PiDb,
  ownerUserId: string,
  id: string,
  patch: {content: string; title?: string; projectKey?: string; tags?: string[]},
): Promise<{kind: "ok"; note: PiNote} | {kind: "too_long"} | {kind: "not_found"}> {
  const current = await getNote(db, ownerUserId, id);
  if (!current) return {kind: "not_found"};
  const title = patch.title === undefined ? current.title : patch.title;
  const projectKey = patch.projectKey === undefined ? current.projectKey : patch.projectKey;
  const tags = patch.tags === undefined ? current.tags : patch.tags;
  const tagsJson = serializeNoteTags(tags);
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE pi_note SET content = ?, title = ?, project_key = ?, ext1 = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND length(?) <= ?",
  ).bind(
    patch.content, title, projectKey, tagsJson, now,
    ownerUserId, id, patch.content, PI_NOTE_CONTENT_MAX,
  ).run();
  if ((result.meta?.changes ?? 0) === 0) return {kind: "too_long"};
  return {
    kind: "ok",
    note: {...current, content: patch.content, title, projectKey, tags, updatedAt: now},
  };
}

/** 物理删除笔记（ADR-0080）。0 行 = 不存在，handler 抛 404。 */
export async function deleteNote(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const result = await db.prepare(
    "DELETE FROM pi_note WHERE owner_user_id = ? AND id = ?",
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
 * `status='active'`（索引含退役行，方案 §17-B5）。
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
    `SELECT f.* FROM ${PI_FACT_FTS_TABLE} s JOIN pi_fact f ON f.id = s.fact_id WHERE s.${PI_FACT_FTS_TABLE} MATCH ? AND f.owner_user_id = ? AND f.status = 'active' ORDER BY rank LIMIT ?`,
  ).bind(phrase, ownerUserId, limit).all();
  return (result.results ?? []).map(rowToFact);
}

/** 笔记检索：haystack 覆盖标题 + 正文。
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
    `SELECT n.* FROM ${PI_NOTE_FTS_TABLE} s JOIN pi_note n ON n.id = s.note_id WHERE s.${PI_NOTE_FTS_TABLE} MATCH ? AND n.owner_user_id = ? ORDER BY rank LIMIT ?`,
  ).bind(phrase, ownerUserId, limit).all();
  return (result.results ?? []).map(rowToNote);
}

// ── 项目（pi_note_project，ADR-0085）────────────────────────

function rowToProject(row: Record<string, unknown>): PiProject {
  const raw = asText(row.status);
  const status = (PI_PROJECT_STATUSES as readonly string[]).includes(raw)
    ? raw as PiProject["status"]
    : "active";
  return {
    id: asText(row.id),
    name: asText(row.name),
    description: asText(row.description),
    status,
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  };
}

/** 项目列表：owner 隔离，按名字排序。d1scan:ignore 走 pi_note_project_owner 左前缀。 */
export async function listProjects(db: PiDb, ownerUserId: string): Promise<PiProject[]> {
  const result = await db.prepare(
    "SELECT * FROM pi_note_project WHERE owner_user_id = ? ORDER BY name, id",
  ).bind(ownerUserId).all();
  return (result.results ?? []).map(rowToProject);
}

export async function getProject(db: PiDb, ownerUserId: string, id: string): Promise<PiProject | null> {
  const row = await db.prepare(
    "SELECT * FROM pi_note_project WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).first();
  return row ? rowToProject(row) : null;
}

export async function createProject(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: {name: string; description?: string; status?: PiProject["status"]},
): Promise<PiProject> {
  const now = nowIso();
  const project: PiProject = {
    id,
    name: input.name,
    description: input.description ?? "",
    status: input.status ?? "active",
    createdAt: now,
    updatedAt: now,
  };
  await db.prepare(
    "INSERT INTO pi_note_project (id, owner_user_id, name, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(id, ownerUserId, project.name, project.description, project.status, now, now).run();
  return project;
}

export type UpdateProjectResult =
  | {kind: "ok"; project: PiProject}
  | {kind: "not_found"};

export async function updateProject(
  db: PiDb,
  ownerUserId: string,
  id: string,
  patch: {name?: string; description?: string; status?: PiProject["status"]},
): Promise<UpdateProjectResult> {
  const current = await getProject(db, ownerUserId, id);
  if (!current) return {kind: "not_found"};
  const name = patch.name === undefined ? current.name : patch.name;
  const description = patch.description === undefined ? current.description : patch.description;
  const status = patch.status === undefined ? current.status : patch.status;
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_note_project SET name = ?, description = ?, status = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
  ).bind(name, description, status, now, ownerUserId, id).run();
  return {kind: "ok", project: {...current, name, description, status, updatedAt: now}};
}

/** 物理删项目；引用它的笔记保留，只把 project_key 置空（talorys: notes unassigned）。 */
export async function deleteProject(db: PiDb, ownerUserId: string, id: string): Promise<boolean> {
  const result = await db.prepare(
    "DELETE FROM pi_note_project WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).run();
  if ((result.meta?.changes ?? 0) === 0) return false;
  await db.prepare(
    "UPDATE pi_note SET project_key = '', updated_at = ? WHERE owner_user_id = ? AND project_key = ?",
  ).bind(nowIso(), ownerUserId, id).run();
  return true;
}

// ── 任务（pi_task）───────────────────────────────────────────

function rowToTask(row: Record<string, unknown>): PiTask {
  const status = asText(row.status);
  return {
    id: asText(row.id),
    title: asText(row.title),
    description: asText(row.description),
    status: status === "done" || status === "in_progress" ? status : "todo",
    priority: piTaskPriorityFromDb(Number(row.priority ?? 0)),
    dueAt: nullableText(row.due_at),
    projectKey: asText(row.project_key),
    completedAt: nullableText(row.completed_at),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
    // ADR-0089（T05）：任务 ext1 = 来源规则 id、ext2 = 自动完成开关。
    // 缺省回落「无来源、不允许自动完成」——人手建任务与执行器无关，且执行器
    // 未经任务开 auto_completable 不得自动标 done（安全总闸）。
    sourceRuleId: parseTaskSourceRuleId(row.ext1),
    autoCompletable: parseAutoCompletable(row.ext2),
    // ADR-0090（D2）：ext3 = 幂等键，规则按模板建任务时写；人手建为 null。
    idempotencyKey: parseIdempotencyKey(row.ext3),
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
  // open 是查询过滤值（迁移前等同于 status='open'），表示所有未完成，不作为写入状态。
  const isOpen = options.status === "open";
  const byStatus = options.status === "todo" ||
    options.status === "in_progress" || options.status === "done";
  const clauses = ["owner_user_id = ?"];
  const binds: unknown[] = [ownerUserId];
  if (isOpen) {
    clauses.push("status IN ('todo', 'in_progress')");
  } else if (byStatus) {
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
    "SELECT * FROM pi_task WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).first();
  return row ? rowToTask(row) : null;
}

/**
 * 新建任务的唯一写入口。
 *
 * **`status` 必须显式写**（D17）：`0205` 的 DDL 是 `status TEXT NOT NULL DEFAULT 'open'`，
 * 而「未完成」的过滤条件是 `status IN ('todo','in_progress')`。任何漏写 `status` 的
 * INSERT 都会落进 `'open'`，那一行随即在任务页与每日摘要里同时消失，且不报错。
 * `0209` 只 UPDATE 了存量行，没有改默认值（改默认值要重建表）。
 */
export async function createTask(
  db: PiDb,
  ownerUserId: string,
  id: string,
  input: {title: string; description?: string; priority?: PiTaskPriority; dueAt?: string | null; projectKey?: string; sourceRuleId?: string | null; autoCompletable?: boolean; idempotencyKey?: string | null},
): Promise<PiTask> {
  const now = nowIso();
  // ADR-0089（T05）：任务 ext1 = 来源规则 id、ext2 = 自动完成开关。
  // 人手建缺省无来源、不允许自动完成（安全总闸）；执行器建任务路径（Phase 2）会显式传这两项。
  const sourceRuleId = input.sourceRuleId ?? null;
  const autoCompletable = input.autoCompletable ?? false;
  // ADR-0090（D2）：ext3 = 幂等键，由 ensureTemplateTask 算好传进来。
  const idempotencyKey = input.idempotencyKey ?? null;
  const task: PiTask = {
    id,
    title: input.title,
    description: input.description ?? "",
    status: "todo",
    priority: input.priority ?? "low",
    dueAt: input.dueAt ?? null,
    projectKey: input.projectKey ?? "",
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    sourceRuleId,
    autoCompletable,
    idempotencyKey,
  };
  await db.prepare(
    "INSERT INTO pi_task (id, owner_user_id, title, description, status, priority, due_at, project_key, ext1, ext2, ext3, created_at, updated_at) VALUES (?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    id, ownerUserId, task.title, task.description, PI_TASK_PRIORITY_VALUE[task.priority],
    task.dueAt, task.projectKey, sourceRuleId ?? "", serializeAutoCompletable(autoCompletable),
    serializeIdempotencyKey(idempotencyKey), now, now,
  ).run();
  return task;
}

/**
 * 按幂等键点查任务（ADR-0090 D2）：规则按模板建任务前先看本期是不是已经建过。
 *
 * 走唯一索引 `pi_task_idempotency (owner_user_id, ext3)`，点查最多 1 行。
 */
export async function findTaskByIdempotencyKey(
  db: PiDb,
  ownerUserId: string,
  idempotencyKey: string,
): Promise<PiTask | null> {
  // d1scan:ignore 走 pi_task_idempotency (owner_user_id, ext3) 唯一索引点查。
  const row = await db.prepare(
    "SELECT * FROM pi_task WHERE owner_user_id = ? AND ext3 = ?",
  ).bind(ownerUserId, idempotencyKey).first();
  return row ? rowToTask(row) : null;
}

export async function updateTask(
  db: PiDb,
  ownerUserId: string,
  id: string,
  patch: {
    description?: string;
    dueAt?: string | null;
    priority?: PiTaskPriority;
    projectKey?: string;
    status?: PiTaskStatus;
    title?: string;
    /** 自动完成开关（ADR-0090 D6）：只写 ext2；**来源规则 ext1 不可改**（事实记录）。 */
    autoCompletable?: boolean;
  },
): Promise<PiTask | null> {
  const current = await getTask(db, ownerUserId, id);
  if (!current) return null;
  const now = nowIso();
  const title = patch.title === undefined ? current.title : patch.title;
  const description = patch.description === undefined ? current.description : patch.description;
  const status = patch.status === undefined ? current.status : patch.status;
  const priority = patch.priority === undefined ? current.priority : patch.priority;
  const dueAt = patch.dueAt === undefined ? current.dueAt : patch.dueAt;
  const projectKey = patch.projectKey === undefined ? current.projectKey : patch.projectKey;
  const autoCompletable = patch.autoCompletable === undefined
    ? current.autoCompletable
    : patch.autoCompletable;
  // 状态切到 done 时记完成时间；切离 done 清空，避免已完成标记残留在待办行上。
  const completedAt = status === "done" ? (current.completedAt ?? now) : null;
  await db.prepare(
    "UPDATE pi_task SET title = ?, description = ?, status = ?, completed_at = ?, priority = ?, due_at = ?, project_key = ?, ext2 = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
  ).bind(
    title, description, status, completedAt, PI_TASK_PRIORITY_VALUE[priority],
    dueAt, projectKey, serializeAutoCompletable(autoCompletable), now, ownerUserId, id,
  ).run();
  return {
    ...current, title, description, status, completedAt, priority, dueAt, projectKey,
    autoCompletable, updatedAt: now,
  };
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
    "UPDATE pi_task SET status = 'done', completed_at = ?, updated_at = ? WHERE owner_user_id = ? AND id = ? AND completed_at IS NULL",
  ).bind(now, now, ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** 物理删除任务（ADR-0080）。0 行 = 不存在，handler 抛 404。 */
export async function deleteTask(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const result = await db.prepare(
    "DELETE FROM pi_task WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

// ── 提醒规则（pi_rule / pi_rule_run）─────────────────────────

function rowToRule(row: Record<string, unknown>): PiRule {
  const kind = asText(row.kind);
  // ADR-0089 / ADR-0090：执行器规则的目标与完成判据走 ext 列真实映射。
  // ext1 双形态（claim 认领已有任务 / template 按模板建任务）、ext2 三态判据；非执行器规则两者皆空。
  const target = parseExecutorTarget(row.ext1);
  return {
    id: asText(row.id),
    name: asText(row.name),
    kind: kind === "digest" || kind === "agent_prompt" || kind === "executor"
      ? kind
      : "reminder",
    message: asText(row.message),
    scheduleSpec: asText(row.schedule_spec),
    timezone: asText(row.timezone),
    enabled: Number(row.enabled ?? 0) === 1,
    nextRunAt: nullableText(row.next_run_at),
    lastRunAt: nullableText(row.last_run_at),
    runCount: Number(row.run_count ?? 0),
    lastStatus: (() => {
      const value = nullableText(row.last_status);
      return value === "ok" || value === "failed" ? value : null;
    })(),
    linkedTaskId: target !== null && target.mode === "claim" ? target.taskId : null,
    taskTemplate: target !== null && target.mode === "template" ? target.template : null,
    completionCriteria: parseCompletionCriteria(row.ext2),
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
    "SELECT * FROM pi_rule WHERE owner_user_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?",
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
    "SELECT * FROM pi_rule WHERE owner_user_id = ? AND id = ?",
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
    linkedTaskId?: string | null; template?: PiTaskTemplate | null;
    completionCriteria?: PiCompletionCriteria | null;
  },
): Promise<PiRule> {
  const now = nowIso();
  const kind: PiRuleKind = input.kind ?? "reminder";
  // agent_prompt 默认关闭：它是唯一会调 AI 的规则类型，误开会产生 token 消耗。
  const enabled = input.enabled ?? kind !== "agent_prompt";
  // 执行器完成判据缺省 manual（HITL 人确认）——这是安全默认，Phase 2 的真机检判据须用户显式选。
  const completionCriteria = kind === "executor"
    ? (input.completionCriteria ?? {type: "manual"})
    : null;
  // 目标双形态互斥（ADR-0090 D3）：template 优先；handler 层已拦「同时给两者」。
  const taskTemplate = kind === "executor" ? (input.template ?? null) : null;
  const linkedTaskId = kind === "executor" && taskTemplate === null
    ? (input.linkedTaskId ?? null)
    : null;
  const rule: PiRule = {
    id,
    name: input.name,
    kind,
    message: input.message ?? "",
    scheduleSpec: input.scheduleSpec,
    timezone: input.timezone ?? PI_TIMEZONE,
    enabled,
    nextRunAt: input.nextRunAt ?? null,
    lastRunAt: null,
    runCount: 0,
    lastStatus: null,
    linkedTaskId,
    taskTemplate,
    completionCriteria,
    createdAt: now,
    updatedAt: now,
  };
  await db.prepare(
    "INSERT INTO pi_rule (id, owner_user_id, name, kind, message, schedule_spec, timezone, enabled, next_run_at, ext1, ext2, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    id, ownerUserId, rule.name, rule.kind, rule.message, rule.scheduleSpec,
    rule.timezone, rule.enabled ? 1 : 0, rule.nextRunAt,
    serializeExecutorTarget(executorTargetOf(linkedTaskId, taskTemplate)),
    serializeCompletionCriteria(completionCriteria),
    now, now,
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
    linkedTaskId?: string | null; template?: PiTaskTemplate | null;
    completionCriteria?: PiCompletionCriteria | null;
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
  // 执行器改绑目标 / 完成判据（ADR-0089 / ADR-0090）。未传则保持原值。
  let linkedTaskId = patch.linkedTaskId === undefined ? current.linkedTaskId : patch.linkedTaskId;
  let taskTemplate = patch.template === undefined ? current.taskTemplate : patch.template;
  // 双形态互斥收口：显式切到 template 就清掉 claim 绑定，反之亦然。
  if (patch.template !== undefined && patch.template !== null) linkedTaskId = null;
  if (patch.linkedTaskId !== undefined && patch.linkedTaskId !== null) taskTemplate = null;
  // 非执行器规则不携带执行器字段（与 completionCriteria 同口径）。
  if (kind !== "executor") {
    linkedTaskId = null;
    taskTemplate = null;
  }
  const completionCriteria = patch.completionCriteria === undefined
    ? current.completionCriteria
    : (kind === "executor" ? patch.completionCriteria : null);
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_rule SET name = ?, kind = ?, message = ?, schedule_spec = ?, timezone = ?, enabled = ?, next_run_at = ?, ext1 = ?, ext2 = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
  ).bind(
    name, kind, message, scheduleSpec, timezone, enabled ? 1 : 0, nextRunAt,
    serializeExecutorTarget(executorTargetOf(linkedTaskId, taskTemplate)),
    serializeCompletionCriteria(completionCriteria),
    now, ownerUserId, id,
  ).run();
  return {
    ...current, name, kind, message, scheduleSpec, timezone, enabled, nextRunAt,
    linkedTaskId, taskTemplate, completionCriteria, updatedAt: now,
  };
}

/**
 * 物理删除规则 + 它的执行记录 / 待确认提议 / 通知（ADR-0080）。四张表无外键，
 * 单 batch 一起删，避免 pi_rule_run / pi_pending_action / pi_notification 留下
 * 指向已消失规则的孤儿行（D10）。
 */
export async function deleteRule(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const results = await db.batch([
    // pi_rule_run 没有 owner 列，用 EXISTS 守 pi_rule 归属，避免跨账号误删。
    db.prepare(
      "DELETE FROM pi_rule_run WHERE rule_id = ? " +
        "AND EXISTS (SELECT 1 FROM pi_rule WHERE id = ? AND owner_user_id = ?)",
    ).bind(id, id, ownerUserId),
    db.prepare(
      "DELETE FROM pi_pending_action WHERE owner_user_id = ? AND target_id = ?",
    ).bind(ownerUserId, id),
    // 通知有 owner 列，直接按 owner + rule 删（在删 pi_rule 之前，顺序不敏感但保持一致）。
    db.prepare(
      "DELETE FROM pi_notification WHERE owner_user_id = ? AND rule_id = ?",
    ).bind(ownerUserId, id),
    db.prepare("DELETE FROM pi_rule WHERE owner_user_id = ? AND id = ?").bind(ownerUserId, id),
  ]);
  return (results[3]?.meta?.changes ?? 0) > 0;
}

/** cron 扫描的到期规则：带 `ownerUserId`，agent_prompt 的 runner 才能按账号取 provider。 */
export type PiDueRule = PiRule & {ownerUserId: string};

/**
 * cron 扫描：跨账号取到期规则（管理员规则对所有账号生效，故不带 owner 过滤）。
 * d1scan:ignore 走 pi_rule_due (enabled, next_run_at) 区间索引，只扫已到期行。
 */
export async function dueRules(
  db: PiDb,
  now: string,
  limit = PI_RULE_DUE_LIMIT,
): Promise<PiDueRule[]> {
  const result = await db.prepare(
    "SELECT * FROM pi_rule WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC, id ASC LIMIT ?",
  ).bind(now, limit).all();
  return (result.results ?? []).map((row) => ({
    ...rowToRule(row),
    ownerUserId: asText(row.owner_user_id),
  }));
}

/**
 * advanceRule 的 statement 形态：只绑定不执行，供 `fireRule` 用 db.batch 与 finishRun 原子提交。
 *
 * 刻意**不写 `updated_at`**（D14）：`listRules` 按 `updated_at DESC` 排序，而每分钟 cron
 * 都会推进一次游标 —— 若在这里 bump，一条 `every:1` 规则会每分钟跳到列表首位。
 * `updated_at` 只由 create / update / toggle 这类用户编辑写。
 */
export function advanceRuleStatement(
  db: PiDb,
  ruleId: string,
  lastRunAt: string,
  nextRunAt: string | null,
  enabled: boolean,
  lastStatus: "ok" | "failed",
): PiDbPreparedStatement {
  return db.prepare(
    "UPDATE pi_rule SET last_run_at = ?, next_run_at = ?, run_count = run_count + 1, enabled = ?, last_status = ? WHERE id = ?",
  ).bind(lastRunAt, nextRunAt, enabled ? 1 : 0, lastStatus, ruleId);
}

/**
 * disableRule 的 statement 形态：只绑定不执行，供 `fireRule` 关规则分支用 db.batch 与 finishRun 原子提交。
 *
 * `lastStatus` 语义（D07）：传值 = 顺手改写结局列；**不传 = 保留原值**。
 * 一次性提醒过了 24 小时窗口属于正常终结，不能把 `last_status` 写成 `'failed'`
 * —— 否则用户重新启用后，第一次真失败会被去重规则吞掉通知。
 */
export function disableRuleStatement(
  db: PiDb,
  ruleId: string,
  lastStatus?: PiRuleLastStatus,
): PiDbPreparedStatement {
  // 同样**不写 `updated_at`**（D14）：关闭规则由 cron 触发（once 终结 / 400 天内无下一次），
  // 不是用户编辑；若在这里 bump，一次性提醒到点后就会跳到规则列表首位。
  if (lastStatus === undefined) {
    return db.prepare(
      "UPDATE pi_rule SET enabled = 0, next_run_at = NULL WHERE id = ?",
    ).bind(ruleId);
  }
  return db.prepare(
    "UPDATE pi_rule SET enabled = 0, next_run_at = NULL, last_status = ? WHERE id = ?",
  ).bind(lastStatus, ruleId);
}

/** 关闭规则（computeNextRun 超 400 天时用；与 advanceRule 分开以免 run_count 被推）。 */
export async function disableRule(
  db: PiDb,
  ruleId: string,
  lastStatus?: PiRuleLastStatus,
): Promise<void> {
  await disableRuleStatement(db, ruleId, lastStatus).run();
}

/**
 * 跳过一次陈旧触发点：只推 next_run_at，不增 run_count、不写执行记录。
 *
 * 同样不写 `updated_at`（D14）—— 跳过是调度器行为，不是用户编辑。
 */
export async function skipRule(
  db: PiDb,
  ruleId: string,
  nextRunAt: string,
): Promise<void> {
  await db.prepare(
    "UPDATE pi_rule SET next_run_at = ? WHERE id = ?",
  ).bind(nextRunAt, ruleId).run();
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

/**
 * 是否有一条**新鲜**的 running 记录（D08）。
 *
 * 每分钟 cron 下，「上一轮还没跑完」属常态：一条超过 60 秒的
 * `agent_prompt` 规则在执行期间 `next_run_at` 尚未推进，下一次扫描仍判到期。
 * 若无条件 `reclaimStaleRunningRuns`，正在跑的那一行会被判 failed，然后再开一条
 * 新跑 —— AI 调用翻倍、结果记两行。这里用「窗口内存在 running」判为仍在执行，
 * 窗口外的 running 才当崩溃残留回收（无 DO 可用，只能靠库内时间戳）。
 *
 * d1scan:ignore 走 pi_rule_run_rule (rule_id, started_at) 左前缀，命中即返回 1 行。
 */
export async function hasFreshRunningRun(
  db: PiDb,
  ruleId: string,
  since: string,
): Promise<boolean> {
  const row = await db.prepare(
    "SELECT 1 AS hit FROM pi_rule_run WHERE rule_id = ? AND status = 'running' AND started_at >= ? LIMIT 1",
  ).bind(ruleId, since).first();
  return row !== null;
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

/** 执行记录的 keyset 游标：`(started_at, id)` 复合（D12）。 */
export interface PiRuleRunCursor {
  startedAt: string;
  id: string;
}

export interface PiRuleRunPage {
  entries: PiRuleRun[];
  hasMore: boolean;
}

/**
 * 分页取执行记录（D12）。
 *
 * 游标必须是 `(started_at, id)` 复合：`startRun` 用的是毫秒精度的 `nowIso()`，
 * 同一 tick 内批量开跑时多行 `started_at` 完全相同，单列游标会漏行或重行。
 * `id` 兜底排序在内存做（`USE TEMP B-TREE FOR LAST TERM OF ORDER BY`），
 * 单规则上限 200 行，代价可忽略 —— 不为此再加一条索引。
 */
export async function listRuleRunsPage(
  db: PiDb,
  ownerUserId: string,
  ruleId?: string,
  limit = 50,
  before?: PiRuleRunCursor | null,
): Promise<PiRuleRunPage> {
  const clauses = ["p.owner_user_id = ?"];
  const binds: unknown[] = [ownerUserId];
  if (ruleId) {
    clauses.push("r.rule_id = ?");
    binds.push(ruleId);
  }
  if (before) {
    // 行值比较而非 `(a < ? OR (a = ? AND b < ?))`：后者 EXPLAIN 只吃到 `rule_id=?`
    // 单边界，前者多拿到 `started_at<?`（SQLite 3.15+ 行值，D1 支持）。
    clauses.push("(r.started_at, r.id) < (?, ?)");
    binds.push(before.startedAt, before.id);
  }
  const sql = "SELECT r.* FROM pi_rule_run r JOIN pi_rule p ON p.id = r.rule_id " +
    `WHERE ${clauses.join(" AND ")} ORDER BY r.started_at DESC, r.id DESC LIMIT ?`;
  // 多取一行判 has_more，避免再发一次 COUNT 查询（D1 子请求预算）。
  const result = await db.prepare(sql).bind(...binds, limit + 1).all();
  const rows = (result.results ?? []).map(rowToRuleRun);
  return {entries: rows.slice(0, limit), hasMore: rows.length > limit};
}

/** 不分页形态（内部调用与测试用）；分页语义见 `listRuleRunsPage`。 */
export async function listRuleRuns(
  db: PiDb,
  ownerUserId: string,
  ruleId?: string,
  limit = 50,
): Promise<PiRuleRun[]> {
  return (await listRuleRunsPage(db, ownerUserId, ruleId, limit)).entries;
}

/**
 * 执行记录保留策略（D06）：**每规则 200 条 + 全局 2000 条**。
 *
 * 原策略是全局 500 条。改成每分钟 cron 后，一条 `every:1` 规则每天产生 1440 行，
 * 全局 500 只能装 8 小时 20 分 —— 一条每天只跑一次的摘要规则，它的上一条记录
 * 会在一天内被这条吵闹的规则挤掉。分规则配额让吵闹规则只挤自己。
 */
export async function pruneRuleRuns(db: PiDb): Promise<void> {
  await db.prepare(
    "DELETE FROM pi_rule_run WHERE id IN (" +
      "SELECT id FROM (" +
        "SELECT id, " +
          "ROW_NUMBER() OVER (PARTITION BY rule_id ORDER BY started_at DESC, id DESC) AS per_rule_rank, " +
          "ROW_NUMBER() OVER (ORDER BY started_at DESC, id DESC) AS global_rank " +
        "FROM pi_rule_run" +
      ") WHERE per_rule_rank > ? OR global_rank > ?" +
    ")",
  ).bind(PI_RULE_RUN_KEEP_PER_RULE, PI_RULE_RUN_KEEP_GLOBAL).run();
}

// ── 通知（pi_notification）────────────────────────────────────

/**
 * `ext1` 存规则类型、`ext2` 存执行结局。
 *
 * 两列都做容错回落：0211 之后手工插入的行、或以后新增的 kind 遇到旧前端，
 * 都不该让整条通知渲染失败。`ext1` 非法时按提醒展示（最不会误导的默认图标），
 * `ext2` 非法时按成功展示（失败会额外带红色标签，宁可少标也不要错标成告警）。
 */
function notificationKindFromDb(value: unknown): PiRuleKind {
  const text = asText(value);
  return (PI_RULE_KINDS as readonly string[]).includes(text) ? text as PiRuleKind : "reminder";
}

function notificationStatusFromDb(value: unknown): PiNotificationStatus {
  return asText(value) === "failed" ? "failed" : "ok";
}

function rowToNotification(row: Record<string, unknown>): PiNotification {
  return {
    id: asText(row.id),
    ruleId: asText(row.rule_id),
    runId: asText(row.run_id),
    kind: notificationKindFromDb(row.ext1),
    status: notificationStatusFromDb(row.ext2),
    title: asText(row.title),
    body: asText(row.body),
    readAt: nullableText(row.read_at),
    createdAt: asText(row.created_at),
  };
}

/**
 * 一次执行最多一条通知的 statement 形态（D09）。
 *
 * `INSERT OR IGNORE` + `pi_notification_run` 唯一索引 = 幂等：同一次执行重试
 * 或者并发写，都只会留下一条。id 复用 run id —— 一跑一通知，天然唯一，
 * 不需要再生成一个 id（也顺手让「删掉后可重插」保持可用）。
 *
 * 规则类型与执行结局写进 `ext1` / `ext2`：通知表不另开业务列，前端靠这两列
 * 区分「提醒到点」「每日摘要」「AI 结果」与失败告警。
 */
export function insertNotificationStatement(
  db: PiDb,
  input: {
    id: string; ownerUserId: string; ruleId: string; runId: string;
    kind: PiRuleKind; status: PiNotificationStatus;
    title: string; body: string; createdAt: string;
  },
): PiDbPreparedStatement {
  return db.prepare(
    "INSERT OR IGNORE INTO pi_notification (id, owner_user_id, rule_id, run_id, title, body, read_at, created_at, ext1, ext2) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)",
  ).bind(
    input.id, input.ownerUserId, input.ruleId, input.runId,
    input.title, input.body, input.createdAt, input.kind, input.status,
  );
}

export interface PiNotificationPage {
  entries: PiNotification[];
  unread: number;
  hasMore: boolean;
}

/** 未读计数：走 pi_notification_unread (owner_user_id, read_at, created_at) 左前缀。 */
export async function countUnreadNotifications(
  db: PiDb,
  ownerUserId: string,
): Promise<number> {
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM pi_notification WHERE owner_user_id = ? AND read_at IS NULL",
  ).bind(ownerUserId).first();
  return Number(row?.n ?? 0);
}

/**
 * 通知列表（keyset 分页 `(created_at, id)`）。
 *
 * `unread` 与列表一起返回：铃铛角标与弹窗内容必须同一次请求里一致，
 * 分两次查会出现「角标 3、列表 2」的错位。
 */
export async function listNotifications(
  db: PiDb,
  ownerUserId: string,
  limit = 50,
  before?: {createdAt: string; id: string} | null,
): Promise<PiNotificationPage> {
  const clauses = ["owner_user_id = ?"];
  const binds: unknown[] = [ownerUserId];
  if (before) {
    // 行值比较：OR 展开式实测只吃到 `owner_user_id=?`，行值式多拿到
    // `(created_at,id)<(?,?)` 的索引范围约束（两种写法返回序列已实测一致）。
    clauses.push("(created_at, id) < (?, ?)");
    binds.push(before.createdAt, before.id);
  }
  const result = await db.prepare(
    `SELECT * FROM pi_notification WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).bind(...binds, limit + 1).all();
  const rows = (result.results ?? []).map(rowToNotification);
  const unread = await countUnreadNotifications(db, ownerUserId);
  return {entries: rows.slice(0, limit), unread, hasMore: rows.length > limit};
}

/** 标记已读；`id` 为空表示全部已读。`WHERE read_at IS NULL` 让重放不覆盖首次已读时间。 */
export async function markNotificationsRead(
  db: PiDb,
  ownerUserId: string,
  id?: string | null,
): Promise<number> {
  const now = nowIso();
  const result = id
    ? await db.prepare(
      "UPDATE pi_notification SET read_at = ? WHERE owner_user_id = ? AND id = ? AND read_at IS NULL",
    ).bind(now, ownerUserId, id).run()
    : await db.prepare(
      "UPDATE pi_notification SET read_at = ? WHERE owner_user_id = ? AND read_at IS NULL",
    ).bind(now, ownerUserId).run();
  return result.meta?.changes ?? 0;
}

/** 物理删除一条通知；返回 false = 该 id 不属于此账号（调用方回 404）。 */
export async function deleteNotification(
  db: PiDb,
  ownerUserId: string,
  id: string,
): Promise<boolean> {
  const result = await db.prepare(
    "DELETE FROM pi_notification WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, id).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** 每账号保留最近 500 条通知（一条语句覆盖所有账号，不按账号循环查）。 */
export async function pruneNotifications(db: PiDb): Promise<void> {
  await db.prepare(
    "DELETE FROM pi_notification WHERE id IN (" +
      "SELECT id FROM (" +
        "SELECT id, ROW_NUMBER() OVER (PARTITION BY owner_user_id ORDER BY created_at DESC, id DESC) AS rn " +
        "FROM pi_notification" +
      ") WHERE rn > ?" +
    ")",
  ).bind(PI_NOTIFICATION_KEEP).run();
}

// ── 任务摘要（digest 聚合用）──────────────────────────────────

export interface PiDigestTask {
  id: string;
  title: string;
  dueAt: string;
  priority: PiTaskPriority;
  /** 命中该条件（不受 LIMIT 影响）的总条数，来自 `COUNT(*) OVER ()`。 */
  total: number;
}

/**
 * 摘要用的「未完成任务」查询（D04 口径：同格式字符串比较，走索引双边界）。
 *
 * 三处调用点各自传已算好的 UTC 区间串，SQL 里不再做 `datetime()` 换算 ——
 * `datetime()` 会让 `EXPLAIN QUERY PLAN` 的上界退化，只剩单边界 + 内存过滤。
 *
 * `COUNT(*) OVER ()` 在 LIMIT 之前统计全量命中行，一次查询同时拿到「前 N 条」
 * 与「总共有多少条」，省掉一段一条 COUNT（D1 子请求预算）。
 *
 * d1scan:ignore 走 pi_task_owner (owner_user_id, status, due_at)：
 *   SEARCH pi_task USING INDEX pi_task_owner (owner_user_id=? AND status=? AND due_at>? AND due_at<?)
 */
export async function listDigestTasks(
  db: PiDb,
  ownerUserId: string,
  range: {from: string; to: string},
  limit: number,
): Promise<PiDigestTask[]> {
  const result = await db.prepare(
    "SELECT id, title, due_at, priority, COUNT(*) OVER () AS total FROM pi_task " +
      "WHERE owner_user_id = ? AND status IN ('todo', 'in_progress') " +
      "AND due_at IS NOT NULL AND due_at >= ? AND due_at < ? ORDER BY due_at ASC, id ASC LIMIT ?",
  ).bind(ownerUserId, range.from, range.to, limit).all();
  return (result.results ?? []).map((row) => ({
    id: asText(row.id),
    title: asText(row.title),
    dueAt: asText(row.due_at),
    priority: piTaskPriorityFromDb(Number(row.priority ?? 0)),
    total: Number(row.total ?? 0),
  }));
}

/** 未完成总数（摘要末行）；`due_at` 不参与，含没有截止时间的任务。 */
export async function countOpenTasks(db: PiDb, ownerUserId: string): Promise<number> {
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM pi_task WHERE owner_user_id = ? AND status IN ('todo', 'in_progress')",
  ).bind(ownerUserId).first();
  return Number(row?.n ?? 0);
}

// ── 用量（pi_usage_daily）────────────────────────────────────

/** UTC 日界（免费额度 00:00 UTC 重置 = 北京 08:00）；禁用本地日界，会错 8 小时。 */
export function utcDay(at: Date = new Date()): string {
  return toDayKey(at);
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
    // 迁移 0208 前的旧行两列为 NULL：hint 归一为空串，cipher 由 CredentialStore 单独取。
    apiKeyHint: nullableText(row.api_key_hint) ?? "",
    priority: Number(row.priority ?? 100),
    enabled: Number(row.enabled ?? 0) === 1,
    lastError: nullableText(row.last_error),
    lastErrorAt: nullableText(row.last_error_at),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  };
}

/**
 * 全局 provider 列表（全站共享，非按账号隔离）。按 `priority ASC, id ASC`——
 * 同 priority 用 id 稳定 tie-break，否则两家同优先级 provider 的接管顺序会随
 * 查询计划变化（D7 顺序必须可复现）。
 *
 * `owner_user_id` 只作「创建者」审计列，读路径不按它过滤；谁能改由 RBAC 的
 * `content:pi-providers:*` 码把关。
 *
 * d1scan:ignore provider 数量个位，全表过滤后排序。
 */
export async function listAiProviders(
  db: PiDb,
  options: {enabledOnly?: boolean} = {},
): Promise<PiAiProvider[]> {
  const clauses: string[] = [];
  if (options.enabledOnly) clauses.push("enabled = 1");
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const result = await db.prepare(
    `SELECT * FROM pi_ai_provider ${where} ORDER BY priority ASC, id ASC`,
  ).all();
  return (result.results ?? []).map(rowToProvider);
}

/** d1scan:ignore 主键点查，单行。全局配置，不按 owner 过滤。 */
export async function getAiProvider(
  db: PiDb,
  id: string,
): Promise<PiAiProvider | null> {
  const row = await db.prepare(
    "SELECT * FROM pi_ai_provider WHERE id = ?",
  ).bind(id).first();
  return row ? rowToProvider(row) : null;
}

/**
 * 按行 id 点查密钥密文（ADR-0082）。只供 CredentialStore 与可用性判据使用，
 * 不进 PiAiProvider 实体、不进任何响应——明文与密文都不出服务端。
 * d1scan:ignore 主键点查，扫描 1 行。
 */
export async function readProviderKeyCipher(
  db: PiDb,
  id: string,
): Promise<string | null> {
  const row = await db.prepare(
    "SELECT api_key_cipher FROM pi_ai_provider WHERE id = ?",
  ).bind(id).first();
  const cipher = row?.["api_key_cipher"];
  return typeof cipher === "string" ? cipher : null;
}

export interface PiAiProviderInput {
  name: string;
  baseUrl: string;
  modelId: string;
  apiType?: PiAiApiType;
  apiKeyRef: string;
  priority?: number;
  enabled?: boolean;
  /** 加密后的密文 / 末四位提示，由 handler 调 key-crypto 生成；明文不进 store。 */
  cipher?: string | null;
  apiKeyHint?: string;
}

/**
 * 新建全局 provider。`createdBy` 只写进 `owner_user_id` 作创建者审计，不参与读取过滤。
 */
export async function createAiProvider(
  db: PiDb,
  createdBy: string,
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
    apiKeyHint: input.apiKeyHint ?? "",
    priority: input.priority ?? 100,
    enabled: input.enabled ?? true,
    lastError: null,
    lastErrorAt: null,
    createdAt: now,
    updatedAt: now,
  };
  // 迁移 0208 后 13 列：新增 api_key_cipher / api_key_hint 两列。
  await db.prepare(
    "INSERT INTO pi_ai_provider (id, owner_user_id, name, base_url, model_id, api_type, api_key_ref, api_key_cipher, api_key_hint, priority, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    id, createdBy, provider.name, provider.baseUrl, provider.modelId,
    provider.apiType, provider.apiKeyRef, input.cipher ?? null,
    provider.apiKeyHint, provider.priority,
    provider.enabled ? 1 : 0, now, now,
  ).run();
  return provider;
}

/** 合并式更新：未传字段保持原值（禁 spread 覆盖，避免把未传字段写成 undefined）。 */
export async function updateAiProvider(
  db: PiDb,
  id: string,
  patch: Partial<PiAiProviderInput>,
): Promise<PiAiProvider | null> {
  const current = await getAiProvider(db, id);
  if (!current) return null;
  const name = patch.name ?? current.name;
  const baseUrl = patch.baseUrl ?? current.baseUrl;
  const modelId = patch.modelId ?? current.modelId;
  const apiType = patch.apiType ?? current.apiType;
  const apiKeyRef = patch.apiKeyRef ?? current.apiKeyRef;
  const priority = patch.priority ?? current.priority;
  const enabled = patch.enabled ?? current.enabled;
  // 未换 key：保留库里现存密文与 hint；换 key：用 handler 加密后的值整组覆盖。
  const currentCipher = await readProviderKeyCipher(db, id);
  const cipher = patch.cipher === undefined ? currentCipher : patch.cipher;
  const apiKeyHint = patch.apiKeyHint === undefined
    ? current.apiKeyHint
    : patch.apiKeyHint;
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_ai_provider SET name = ?, base_url = ?, model_id = ?, api_type = ?, api_key_ref = ?, api_key_cipher = ?, api_key_hint = ?, priority = ?, enabled = ?, updated_at = ? WHERE id = ?",
  ).bind(
    name, baseUrl, modelId, apiType, apiKeyRef, cipher, apiKeyHint, priority,
    enabled ? 1 : 0, now, id,
  ).run();
  return {
    ...current, name, baseUrl, modelId, apiType, apiKeyRef, priority, enabled,
    apiKeyHint, updatedAt: now,
  };
}

/** 只切启停；0 行命中 = 不存在或已删。全局配置，不按 owner 限权。 */
export async function toggleAiProvider(
  db: PiDb,
  id: string,
  enabled: boolean,
): Promise<boolean> {
  const result = await db.prepare(
    "UPDATE pi_ai_provider SET enabled = ?, updated_at = ? WHERE id = ?",
  ).bind(enabled ? 1 : 0, nowIso(), id).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** 物理删行、保留 Secret：Secret 是部署侧资源，删行不能动它（D7 红线；ADR-0080）。 */
export async function deleteAiProvider(
  db: PiDb,
  id: string,
): Promise<boolean> {
  const result = await db.prepare(
    "DELETE FROM pi_ai_provider WHERE id = ?",
  ).bind(id).run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * 记一次切换失败原因。由 `callWithFallback` 在独立 try/catch 里调用：
 * 写失败只影响展示，不能把主流程从「切换下一家」变成「整轮失败」。
 */
export async function recordAiProviderError(
  db: PiDb,
  id: string,
  message: string,
): Promise<void> {
  const now = nowIso();
  await db.prepare(
    "UPDATE pi_ai_provider SET last_error = ?, last_error_at = ?, updated_at = ? WHERE id = ?",
  ).bind(message.slice(0, 500), now, now, id).run();
}
