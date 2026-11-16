/**
 * 独立「Pi 助手」模块（ADR-0077）的后台视图类型 + Zod schema 真源。
 *
 * 放 shared 是为了让后台 UI（src/components/admin/pi/）与 server 用同一形状
 * 给 AJAX 载荷定型——MingCi.ts / ZhongYao.ts 就是这么做的。字段加在这里会
 * 同时在两侧报编译错，避免载荷悄悄不匹配。
 *
 * 分层：本文件只放「视图形状 + 校验 + 长度/状态常量」，不放模型 id 常量
 * （Workers AI 默认模型 id 在双 wrangler 配置的 vars.PI_MODEL_ID，第三方模型
 * id 在 pi_ai_provider 表行内——单一真源，见 ADR-0077 D7）。
 *
 * API 形状按真实 agents@0.33.0 / pi-durable@1.5.2 校准（方案 §19）：会话状态
 * 用 pi.live（AgentState/RunState）+ busy() + harness.pending()，不自造
 * entries/currentModelId 字段。
 */

import {z} from "zod";

// ── 会话 ──────────────────────────────────────────────────────
export interface PiSessionAdmin {
  id: string;
  /** DO 路由名（pi:<id>），由 pi_session.do_name 读出，物删时 getByName 用它。 */
  doName: string;
  title: string;
  modelId: string | null;
  lastOperationId: string | null;
  deleting: boolean;
  transcriptEpoch: number;
  createdAt: string;
  updatedAt: string;
}

export interface PiSessionInput {
  title?: string;
}

export interface PiBoard {
  entries: PiSessionAdmin[];
}

export interface PiSubmitReceipt {
  operationId: string;
  accepted: boolean;
}

/** 会话运行时状态（API 校准后的薄视图，见方案 §19 第 6 项）。 */
export interface PiAgentState {
  busy: boolean;
  /** pi.live 的 AgentState（含 runFailure?），无 run 时为 undefined。 */
  live: PiLiveState | null;
  pending: PiPendingOperation[];
  /** DO storage 内的 transcript_epoch；null = DO 从未收到过提交（与 D1 比对判快照丢失）。 */
  transcriptEpoch: number | null;
}

/** 仅取 UI 需要的字段，避免把整个 AgentState 的库内形状固定进 shared。 */
export interface PiLiveState {
  runFailure: {reason?: string; message?: string} | null;
}

export interface PiPendingOperation {
  id: string;
  status: "queued" | "running";
}

export interface PiEntry {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  createdAt: string | null;
}

// ── 记忆（pi_fact / pi_fact_review）────────────────────────────
export type PiFactStatus = "active" | "historical" | "uncertain";

export interface PiFact {
  id: string;
  content: string;
  category: string;
  source: string;
  status: PiFactStatus;
  supersededBy: string | null;
  validFrom: string | null;
  validUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PiFactRelationship =
  | "contradiction"
  | "possible_update"
  | "supersedes"
  | "refines";

export interface PiFactReview {
  id: string;
  factId: string;
  otherId: string;
  relationship: PiFactRelationship;
  reason: string;
  resolvedAt: string | null;
  createdAt: string;
}

// ── 笔记（pi_note）────────────────────────────────────────────
export interface PiNote {
  id: string;
  title: string;
  content: string;
  projectKey: string;
  updateNote: string;
  createdAt: string;
  updatedAt: string;
}

// ── 任务（pi_task）────────────────────────────────────────────
export type PiTaskStatus = "open" | "done";

export interface PiTask {
  id: string;
  title: string;
  description: string;
  status: PiTaskStatus;
  priority: number;
  dueAt: string | null;
  projectKey: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ── 提醒规则（pi_rule / pi_rule_run）──────────────────────────
export type PiRuleKind = "reminder" | "digest" | "agent_prompt";

export interface PiRule {
  id: string;
  name: string;
  kind: PiRuleKind;
  message: string;
  scheduleSpec: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  runCount: number;
  createdAt: string;
  updatedAt: string;
}

export type PiRuleRunStatus = "running" | "ok" | "failed";

export interface PiRuleRun {
  id: string;
  ruleId: string;
  startedAt: string;
  finishedAt: string | null;
  status: PiRuleRunStatus;
  result: string | null;
  error: string | null;
}

// ── Zod schema（校验真源） ─────────────────────────────────────
export const PI_PROMPT_MAX_LENGTH = 8000;
export const PI_DO_NAME_PREFIX = "pi:";
export const PI_VIEW_WINDOW = 50;
export const PI_VIEW_WINDOW_MAX = 100;
export const PI_MAX_TURNS = 12;
export const PI_MEMORY_TOKEN_BUDGET = 1500;
export const PI_MEMORY_MAX_FACTS = 8;
export const PI_MEMORY_MAX_PREFERENCES = 4;
export const PI_PENDING_ACTION_TTL_MS = 14 * 24 * 3600_000;
export const PI_RULE_MAX_DAYS = 400;
export const PI_ACTION_LOG_KEEP = 2000;
export const PI_ACTION_FLAG_RULES = ["supersede", "delete", "cross_project"] as const;
export const PI_PROVIDER_RETRYABLE_STATUS = [429, 500, 502, 503, 504] as const;
export const PI_PROVIDER_FATAL_STATUS = [400, 401, 403] as const;

export const piSessionCreateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
});

export const piSessionUpdateSchema = piSessionCreateSchema.partial();

export const piPromptSchema = z.object({
  text: z.string().min(1).max(PI_PROMPT_MAX_LENGTH),
  operationId: z.string().min(1).max(255),
});

// ── 记忆/笔记 schema ──────────────────────────────────────────
export const PI_FACT_CONTENT_MAX = 2000;
export const PI_NOTE_CONTENT_MAX = 100_000;

export const PI_FACT_STATUSES = ["active", "historical", "uncertain"] as const;
export const PI_FACT_RELATIONSHIPS = [
  "contradiction",
  "possible_update",
  "supersedes",
  "refines",
] as const;

export const piFactCreateSchema = z.object({
  content: z.string().trim().min(1).max(PI_FACT_CONTENT_MAX),
  category: z.string().trim().max(64).optional(),
  source: z.string().trim().max(64).optional(),
  status: z.enum(PI_FACT_STATUSES).optional(),
});

export const piFactUpdateSchema = z.object({
  content: z.string().trim().min(1).max(PI_FACT_CONTENT_MAX).optional(),
  category: z.string().trim().max(64).optional(),
  source: z.string().trim().max(64).optional(),
  status: z.enum(PI_FACT_STATUSES).optional(),
});

/** 纠错：新内容 + 旧事实 id（旧行转 historical，新行 active）。 */
export const piFactCorrectSchema = z.object({
  factId: z.string().min(1).max(11),
  content: z.string().trim().min(1).max(PI_FACT_CONTENT_MAX),
  category: z.string().trim().max(64).optional(),
  reason: z.string().trim().max(500).optional(),
});

export const piFactReviewCreateSchema = z.object({
  factId: z.string().min(1).max(11),
  otherId: z.string().min(1).max(11),
  relationship: z.enum(PI_FACT_RELATIONSHIPS),
  reason: z.string().trim().max(500).optional(),
});

export const piFactReviewResolveSchema = z.object({
  resolution: z.enum(["supersede", "dismiss"]),
});

export const piNoteCreateSchema = z.object({
  title: z.string().trim().max(200).optional(),
  content: z.string().max(PI_NOTE_CONTENT_MAX).optional(),
  projectKey: z.string().trim().max(64).optional(),
});

/** 只改名 / 追加正文（`append` 拼到现有 content 之后），不做整段覆盖。 */
export const piNoteUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  append: z.string().min(1).max(PI_NOTE_CONTENT_MAX).optional(),
  updateNote: z.string().trim().max(500).optional(),
  projectKey: z.string().trim().max(64).optional(),
});

// ── 任务 schema ───────────────────────────────────────────────
export const PI_TASK_STATUSES = ["open", "done"] as const;

export const piTaskCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).optional(),
  priority: z.number().int().min(0).max(9).optional(),
  dueAt: z.string().trim().max(40).optional(),
  projectKey: z.string().trim().max(64).optional(),
});

export const piTaskUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).optional(),
  priority: z.number().int().min(0).max(9).optional(),
  dueAt: z.string().trim().max(40).nullable().optional(),
  projectKey: z.string().trim().max(64).optional(),
});

// ── 规则 schema ───────────────────────────────────────────────
export const PI_RULE_KINDS = ["reminder", "digest", "agent_prompt"] as const;
export const PI_RULE_RUN_KEEP = 500;

export const piRuleCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(PI_RULE_KINDS).optional(),
  message: z.string().max(2000).optional(),
  scheduleSpec: z.string().trim().min(1).max(200),
  timezone: z.string().trim().max(64).optional(),
  enabled: z.boolean().optional(),
});

export const piRuleUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  kind: z.enum(PI_RULE_KINDS).optional(),
  message: z.string().max(2000).optional(),
  scheduleSpec: z.string().trim().min(1).max(200).optional(),
  timezone: z.string().trim().max(64).optional(),
  enabled: z.boolean().optional(),
});

// ── 审计（pi_action_log）──────────────────────────────────────
/**
 * flag 五值：normal 正常写；supersede 退役旧行；delete 软删；cross_project 跨项目写；
 * rollback 由回滚动作自身产生的新行。`PI_ACTION_FLAG_RULES` 是判定的三档，另两档是基线。
 */
export type PiActionFlag = "normal" | "supersede" | "delete" | "cross_project" | "rollback";

export const PI_ACTION_FLAGS = [
  "normal",
  "supersede",
  "delete",
  "cross_project",
  "rollback",
] as const;

/** source 三值：agent = 自动写工具；user = 后台人工（含回滚）；cron = 定时触发。 */
export type PiActionSource = "agent" | "user" | "cron";

export const PI_ACTION_SOURCES = ["agent", "user", "cron"] as const;

export interface PiActionLog {
  id: string;
  tool: string;
  targetTable: string;
  targetId: string;
  /** 目标行写入前的快照 JSON；新增为 null（回滚语义 = 撤销新增）。 */
  beforeJson: string | null;
  afterJson: string | null;
  source: PiActionSource;
  flag: PiActionFlag;
  rolledBackAt: string | null;
  writtenAt: string;
}

// ── 规则特例待确认（pi_pending_action）────────────────────────
export type PiPendingActionStatus = "pending" | "confirmed" | "cancelled" | "failed";

export const PI_PENDING_ACTION_STATUSES = [
  "pending",
  "confirmed",
  "cancelled",
  "failed",
] as const;

/** 唯一允许走「人工确认」的写操作工具名（方案 §6 规则特例）。 */
export const PI_RULE_ACTION_TOOL = "proposeRuleChange";

export const PI_RULE_PROPOSAL_OPS = ["create", "update", "delete"] as const;

export type PiRuleProposalOp = (typeof PI_RULE_PROPOSAL_OPS)[number];

/** 规则的可比快照：`updatedAt` 参与指纹，让「读之后被人改过」必然对不上。 */
export interface PiRuleProposalFields {
  name: string;
  kind: PiRuleKind;
  message: string;
  scheduleSpec: string;
  timezone: string;
  enabled: boolean;
  updatedAt: string;
}

/** 存 `pi_pending_action.payload` 的 JSON 形状。 */
export interface PiRuleProposal {
  op: PiRuleProposalOp;
  /** 目标值；op=delete 时 null。 */
  fields: Omit<PiRuleProposalFields, "updatedAt"> | null;
  /** update/delete 时提议者看到的那一版；op=create 时 null。 */
  expected: PiRuleProposalFields | null;
}

export interface PiPendingAction {
  id: string;
  conversationId: string | null;
  tool: string;
  targetId: string | null;
  /** `pi_rule.updated_at` 的 epoch 秒，做数值快检；权威判定是 payload.expected 指纹。 */
  targetVersion: number;
  payload: string;
  preview: string;
  status: PiPendingActionStatus;
  expiresAt: string;
  resolvedAt: string | null;
  result: string | null;
  createdAt: string;
}

// ── 用量（pi_usage_daily）─────────────────────────────────────
/** 按 UTC 日界累加（免费额度 00:00 UTC 重置 = 北京 08:00）。不是账单，不含金额。 */
export interface PiUsageDay {
  day: string;
  aiRequests: number;
  inputTokens: number;
  outputTokens: number;
  toolCalls: number;
  aiErrors: number;
}

export const PI_USAGE_WINDOW_DAYS = 7;
