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

import {normalizeDueAt} from "./PiDueAt";

// ── 会话 ──────────────────────────────────────────────────────
export interface PiSessionAdmin {
  id: string;
  /** DO 路由名（pi:<id>），由 pi_session.do_name 读出，物删时 getByName 用它。 */
  doName: string;
  title: string;
  modelId: string | null;
  lastOperationId: string | null;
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
  /**
   * 生成中的 partial 快照（思考/正文累积全文），仅在 busy 时非空。
   * SSE 正常时前端走 SSE（~100ms）；SSE 不可用回落到轮询时，靠它照样能展开思考、
   * 实时显示正文，避免「生成中只有三个点、思考标签看不到」。
   */
  partial: {thinking: string; text: string} | null;
  pending: PiPendingOperation[];
  /** DO storage 内的 transcript_epoch；null = DO 从未收到过提交（与 D1 比对判快照丢失）。 */
  transcriptEpoch: number | null;
}

/** 仅取 UI 需要的字段，避免把整个 AgentState 的库内形状固定进 shared。 */
export interface PiLiveState {
  runFailure: {reason?: string; message?: string} | null;
}

/**
 * SSE 流式事件（ADR-0083）：`GET ajax/pi/[id]/stream` 每个 revision 推一条。
 * 载荷是 partial 全量快照（非 delta），前端直接渲染、不做增量合并；
 * `done=true` 表示本次 run 已结束、partial 已转正为 transcript 的 assistant entry，
 * 前端收到后拉一次全量 entries 并关流。
 */
export interface PiStreamEvent {
  busy: boolean;
  /** 生成中的思考累积全文；无则空串。 */
  thinking: string;
  /** 生成中的正文累积全文；无则空串。 */
  text: string;
  /** 本轮回复失败原因（取自 pi.live.runFailure），无则 null。 */
  runFailure: {reason?: string; message?: string} | null;
  done: boolean;
}

export interface PiPendingOperation {
  id: string;
  status: "queued" | "running";
}

export interface PiEntry {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  /** 回复正文：只含 `type: "text"` 块，thinking / toolCall 不混入（避免乱码碎片）。 */
  text: string;
  /** 思考过程：只含 `type: "thinking"` 块；非 assistant 恒为空串。前端折叠显示。 */
  thinking: string;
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
  /** 标签 id 列表（ADR-0086），存 pi_note.ext1 的 JSON。 */
  tags: string[];
}

// ── 笔记标签（ADR-0086）───────────────────────────────────────
/** 标签字典项。字典全局共享（存 settings 表 pi_note_tags），所有人看到同一份。 */
export interface PiNoteTag {
  id: string;
  name: string;
  /** 可选配色；缺省时前端按 name 取稳定色相（参照记忆页分类）。 */
  color?: string;
}

/** 单篇笔记可贴的标签数上限。 */
export const PI_NOTE_TAGS_MAX = 10;
/** 标签字典全局上限。 */
export const PI_NOTE_TAG_DICTIONARY_MAX = 50;
/** 标签名字符上限。 */
export const PI_NOTE_TAG_NAME_MAX = 30;

/** 笔记身上的标签 id 列表（存 ext1）。先去重再判上限（去重后 ≤10），元素非空。 */
export const piNoteTagsFieldSchema = z
  .array(z.string().trim().min(1).max(64))
  .transform((items) => Array.from(new Set(items)))
  .refine((items) => items.length <= PI_NOTE_TAGS_MAX, {
    message: "too_many_tags",
  });

/** 标签字典（存 settings pi_note_tags）。上限 + 名字长度 + 可选配色。 */
export const piNoteTagDictionarySchema = z
  .array(
    z.object({
      id: z.string().trim().min(1).max(64),
      name: z.string().trim().min(1).max(PI_NOTE_TAG_NAME_MAX),
      color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/u).optional(),
    }),
  )
  .max(PI_NOTE_TAG_DICTIONARY_MAX)
  .transform((items) => {
    const seen = new Set<string>();
    return items.filter((tag) => {
      if (seen.has(tag.id)) return false;
      seen.add(tag.id);
      return true;
    });
  });

/** 标签字典整份写入的载荷。 */
export const piNoteTagDictionaryInputSchema = z.object({
  tags: piNoteTagDictionarySchema,
});

/**
 * 生成标签 id（v4 UUID，36 字符 < schema 的 64 上限）。
 *
 * 不能用 `crypto.randomUUID`：它只在安全上下文（https / localhost）存在，
 * 局域网 http 地址（如 `http://192.168.x.x:4321`）下是 undefined，点「添加」
 * 会抛 TypeError 被外层 catch 成「网络错误」。`crypto.getRandomValues` 无此限制。
 */
export function newPiNoteTagId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ── 项目（pi_note_project，ADR-0085）─────────────────────────
/** 项目状态（ADR-0085）：与 talorys Project 四态一致。 */
export const PI_PROJECT_STATUSES = ["active", "paused", "completed", "archived"] as const;
export type PiProjectStatus = (typeof PI_PROJECT_STATUSES)[number];

export interface PiProject {
  id: string;
  name: string;
  description: string;
  status: PiProjectStatus;
  createdAt: string;
  updatedAt: string;
}

// ── 任务（pi_task）────────────────────────────────────────────
/** 任务状态（ADR-0084）：todo / in_progress / done 三态，DB 直接存文本。 */
export type PiTaskStatus = "todo" | "in_progress" | "done";

/** 任务优先级四档（ADR-0084）：DB 存 0/3/6/9，API 层收发枚举。 */
export type PiTaskPriority = "low" | "medium" | "high" | "urgent";

/**
 * 任务分类（ADR-0094 D4）：ai_agent = AI Agent 任务，执行器跑 agent 处理；
 * normal = 普通任务，执行器跳过、留给人做。DB 无 CHECK 约束，未知值读侧回落 normal。
 */
export type PiTaskType = "ai_agent" | "normal";
export const PI_TASK_TYPES = ["ai_agent", "normal"] as const;

export interface PiTask {
  id: string;
  title: string;
  description: string;
  status: PiTaskStatus;
  priority: PiTaskPriority;
  /** 计划开始时间（ADR-0094 D1，T19/UTC）；历史任务由迁移 0217 回填，运行期写路径显式写入。 */
  startAt: string | null;
  dueAt: string | null;
  /** 任务分类（ADR-0094 D4），缺省 normal。 */
  taskType: PiTaskType;
  projectKey: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * 来源规则 id（ADR-0089，存 `pi_task.ext1`）：任务由哪条规则创建/认领，可追溯。
   * 人手建的任务为 null。
   */
  sourceRuleId: string | null;
  /**
   * 幂等键（ADR-0090，存 `pi_task.ext3`，形如 `<ruleId>:<periodKey>`）。
   * 规则按模板建任务时用：同一规则同一周期只会有一条任务，由唯一索引硬保证。
   * 人手建的任务为 null。
   */
  idempotencyKey: string | null;
}

// ── 提醒规则（pi_rule / pi_rule_run）──────────────────────────
/**
 * 规则类型（ADR-0089 新增 `executor`）：
 * - `reminder` / `digest` / `agent_prompt` 全程只读，不写任务；
 * - `executor` 是执行器：到点针对一条目标任务真干活（有工具循环），干完走待确认提议。
 */
export type PiRuleKind = "reminder" | "digest" | "agent_prompt" | "executor";

/** 模板建任务的周期语义（ADR-0090 D3）：决定幂等键的周期粒度。 */export const PI_TASK_TEMPLATE_PERIODS = ["once", "daily", "weekly", "monthly"] as const;
export type PiTaskTemplatePeriod = (typeof PI_TASK_TEMPLATE_PERIODS)[number];

/**
 * 执行器自动建任务的模板（ADR-0090 D3，存在 `pi_rule.ext1` 的 template 分支）。
 */
export interface PiTaskTemplate {
  /** 任务标题，支持 `{{date}}` 占位（替换为建任务当天的 `YYYY-MM-DD`）。 */
  title: string;
  description?: string;
  priority?: PiTaskPriority;
  /** 所属项目键，缺省空串。 */
  projectKey?: string;
  /** 相对建任务当天（UTC）的天数偏移：0 = 今天，7 = 一周后；缺省无截止时间。 */
  dueInDays?: number;
  period: PiTaskTemplatePeriod;
}

/**
 * 执行器目标（ADR-0090 D3，存 `pi_rule.ext1`）：
 * - `claim`：认领一条已存在任务（Phase 1 形态，老数据无 `mode` 字段仍解析为此）；
 * - `template`：到点按模板建任务（Phase 2）。
 */
export type PiExecutorTarget =
  | {mode: "claim"; taskId: string}
  | {mode: "template"; template: PiTaskTemplate};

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
  /** 上一次执行的结局（`ok` / `failed` / `null` 表示从未执行）。
   *  用途：连续失败只在首次发通知，避免每分钟失败的规则刷屏（D07）。 */
  lastStatus: PiRuleLastStatus;
  /**
   * 执行器规则认领的目标任务 id（存 ext1 的 claim 分支，ADR-0089）。
   * template 模式或非执行器规则恒 null。
   */
  linkedTaskId: string | null;
  /**
   * 执行器规则的任务模板（存 ext1 的 template 分支，ADR-0090）。
   * claim 模式或非执行器规则恒 null。
   */
  taskTemplate: PiTaskTemplate | null;
  createdAt: string;
  updatedAt: string;
}

export type PiRuleLastStatus = "ok" | "failed" | null;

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

// ── 通知（pi_notification）────────────────────────────────────

/** 通知对应的执行结局：`ok` = 有内容要给人看，`failed` = 执行出错。 */
export type PiNotificationStatus = "ok" | "failed";

export interface PiNotification {
  id: string;
  ruleId: string;
  runId: string;
  /** 产生这条通知的规则类型，写入时快照进 `ext1`（规则后来删了也还能展示图标）。 */
  kind: PiRuleKind;
  /** 执行结局，写入时快照进 `ext2`；前端据此决定是否打「执行失败」红标。 */
  status: PiNotificationStatus;
  title: string;
  /** 正文只存执行结果原文。失败文案由前端按 `status` 渲染，库里不掺界面措辞。 */
  body: string;
  readAt: string | null;
  createdAt: string;
}

// ── 摘要通知的结构化正文（pi.digest.v1）────────────────────────
//
// 摘要（digest）规则的通知正文存结构化 JSON，前端元素化渲染（概要元素行 +
// 原位展开分段卡片），每段以卡片元素呈现。措辞（章节标题 / 优先级 /
// 概要句 / 逾期天数）一律不进库，由前端按 i18n 渲染；库里只放稳定 token
// （任务标题、dueAt、priority、算好的 daysOverdue）。老通知没有 `format` 标记，
// 按旧 markdown 渲染（向后兼容，不丢历史）。

/** 结构化摘要正文的格式标记，写进 `body` JSON 的 `format` 字段。 */
export const PI_DIGEST_NOTIFICATION_FORMAT = "pi.digest.v1";

/** 摘要的一个章节：`overdue` = 已逾期，`dueToday` = 今天到期。 */
export type PiDigestSectionType = "overdue" | "dueToday";

/** 摘要章节里的一条任务。`priority` / `daysOverdue` 是稳定 token，措辞由前端拼。 */
export interface PiDigestTask {
  title: string;
  /** UTC `YYYY-MM-DD HH:MM:SS`，仅用于展开后展示原始到期时刻。 */
  dueAt: string;
  /** 小写稳定 token，前端按 i18n 映射成「高 / 紧急 / 中 / 低」。空串 = 无优先级。 */
  priority: string;
  /** 已逾期天数（后端算好），仅 overdue 段有值；前端只拼「逾期 N 天」。 */
  daysOverdue: number;
}

/** 摘要的一个章节。`count` 是该段总数（含被截断的），`tasks` 是展示的明细。 */
export interface PiDigestSection {
  type: PiDigestSectionType;
  count: number;
  tasks: PiDigestTask[];
}

/** 摘要通知的结构化正文。 */
export interface PiDigestNotification {
  opening: string;
  /** 全站未完成待办数（尾行「还有 N 件没完成」用）。 */
  totalOpen: number;
  sections: PiDigestSection[];
}

/**
 * 判一段通知 `body` 是不是结构化摘要正文。
 *
 * 只有 digest 规则、且 `body` 是带 `pi.digest.v1` 标记的合法 JSON 才返回结构；
 * 否则返回 null，调用方按旧 markdown 渲染。解析失败一律回落 null，不抛错
 * （fast-fail 用在写路径，读路径坏一条不能让整个通知列表崩）。
 */
export function parseDigestNotification(body: string): PiDigestNotification | null {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{")) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.format !== PI_DIGEST_NOTIFICATION_FORMAT) return null;
  if (typeof record.totalOpen !== "number" || !Array.isArray(record.sections)) return null;
  if (typeof record.opening !== "string") return null;

  const sections: PiDigestSection[] = [];
  for (const item of record.sections) {
    if (typeof item !== "object" || item === null) return null;
    const section = item as Record<string, unknown>;
    if (section.type !== "overdue" && section.type !== "dueToday") return null;
    if (typeof section.count !== "number" || !Array.isArray(section.tasks)) return null;
    const tasks: PiDigestTask[] = [];
    for (const taskItem of section.tasks) {
      if (typeof taskItem !== "object" || taskItem === null) return null;
      const task = taskItem as Record<string, unknown>;
      if (typeof task.title !== "string" || typeof task.dueAt !== "string") return null;
      if (typeof task.priority !== "string" || typeof task.daysOverdue !== "number") return null;
      tasks.push({
        title: task.title,
        dueAt: task.dueAt,
        priority: task.priority,
        daysOverdue: task.daysOverdue,
      });
    }
    sections.push({type: section.type, count: section.count, tasks});
  }
  return {opening: record.opening, totalOpen: record.totalOpen, sections};
}

// ── Zod schema（校验真源） ─────────────────────────────────────
export const PI_PROMPT_MAX_LENGTH = 8000;
export const PI_DO_NAME_PREFIX = "pi:";
export const PI_VIEW_WINDOW = 50;
export const PI_VIEW_WINDOW_MAX = 100;
export const PI_MAX_TURNS = 12;
/** 执行器「不指定任务」时单轮最多处理几条到期任务（ADR-0093 D2）：串行跑 N 条 = N 次 agent 循环，
 *  5 条已是几分钟量级；超出部分下一分钟继续捞（仍到期不会被漏），避免一次烧穿 AI 额度。 */
export const PI_EXECUTOR_BATCH_MAX = 5;
export const PI_MEMORY_TOKEN_BUDGET = 1500;
export const PI_MEMORY_MAX_FACTS = 8;
export const PI_MEMORY_MAX_PREFERENCES = 4;
export const PI_PENDING_ACTION_TTL_MS = 14 * 24 * 3600_000;
export const PI_RULE_MAX_DAYS = 400;
/** 单条规则保留的执行记录条数（D06）：全局 500 在每分钟 cron 下会把历史刷成 8 小时。 */
export const PI_RULE_RUN_KEEP_PER_RULE = 200;
/** 执行记录全局上限（防止规则条数无限增长把整表撑大）。 */
export const PI_RULE_RUN_KEEP_GLOBAL = 2000;
/** 单次执行结果落库长度上限（D05）：AI 输出无长度上限，不截断最坏单表 25 MB。 */
export const PI_RULE_RUN_RESULT_MAX = 8000;
/** 每账号通知保留条数。 */
export const PI_NOTIFICATION_KEEP = 500;
/**
 * 表单「执行太频繁」提示的阈值（分钟）。
 *
 * 每天条数 = 1440 / 间隔；间隔 < 30 时每天 > 48 条，10 天内必触到 500 条上限。
 * 前端只在间隔小于该值时才显示提示，避免正常配置被文案打扰。
 */
export const PI_NOTIFICATION_HIGH_FREQUENCY_MINUTES = 30;
/** 单条通知正文上限：通知中心一次列 50 条，照搬 8000 字符会让首屏拉到 400 KB 文本。 */
export const PI_NOTIFICATION_BODY_MAX = 2000;
/** 通知列表默认 / 最大页大小。 */
export const PI_NOTIFICATION_PAGE_SIZE = 50;
export const PI_NOTIFICATION_PAGE_SIZE_MAX = 200;
/** 同规则正在执行的时间窗：窗内不重复开跑（D08），超出窗口视为崩溃残留并回收。 */
export const PI_RULE_RUNNING_STALE_MS = 5 * 60_000;
/** 摘要每段最多列出的条数（D05），其余折成「还有 N 条」。 */
export const PI_DIGEST_SECTION_LIMIT = 20;
/** 摘要开场白（规则 message）在结构化正文里的封顶长度：撑满 2000 会把任务明细挤没。 */
export const PI_DIGEST_OPENING_MAX = 200;
/** cron 单轮扫描到期规则的条数上限（D13）：每条 4–5 次 D1 子请求。 */
export const PI_RULE_DUE_LIMIT = 100;
/** cron 单轮最多执行的 agent_prompt 条数（每次都是一次 AI 调用）。 */
export const PI_RULE_AGENT_PROMPT_PER_TICK = 20;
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
/** create 上限（方案 §6：`piNoteCreateSchema` content 0–50,000）。 */
export const PI_NOTE_CREATE_CONTENT_MAX = 50_000;
/** patch 追加上限（方案 §6：`piNotePatchSchema` content 只追加且 ≤100,000）。 */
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
  // 生效起点；缺省由 store 取写入时刻（与旧行为一致）。
  validFrom: z.string().trim().max(32).optional(),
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

/**
 * 评审处理四动作（方案 §6 / §11）：
 * - `replace`：fact 转 historical 并指向 other（other 取代 fact）；
 * - `discard`：物理删掉 other，fact 保持 active；
 * - `merge`：other 正文并入 fact，other 转 historical 指回 fact；
 * - `keep_both`：只关闭评审，两侧都保持 active。
 */
export const PI_FACT_REVIEW_ACTIONS = ["replace", "discard", "merge", "keep_both"] as const;

export type PiFactReviewAction = (typeof PI_FACT_REVIEW_ACTIONS)[number];

export const piReviewResolveSchema = z.object({
  action: z.enum(PI_FACT_REVIEW_ACTIONS),
});

export const piNoteCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().max(PI_NOTE_CREATE_CONTENT_MAX),
  projectKey: z.string().trim().max(64).optional(),
  tags: piNoteTagsFieldSchema.optional(),
});

/** 只改名 / 追加正文（方案 §6：`content` 为追加语义，库内条件判长 >100,000 拒）。 */
export const piNoteUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  content: z.string().min(1).max(PI_NOTE_CONTENT_MAX).optional(),
  updateNote: z.string().trim().max(500).optional(),
  projectKey: z.string().trim().max(64).optional(),
  tags: piNoteTagsFieldSchema.optional(),
});

/**
 * 整段覆盖正文（ADR-0085，1:1 复刻 talorys PATCH）：`content` 允许空串 = 清空。
 * 与追加 schema 分开，PUT body 带 `mode:"overwrite"` 时走覆盖，旧调用方不变。
 */
export const piNoteOverwriteSchema = z.object({
  content: z.string().max(PI_NOTE_CONTENT_MAX),
  title: z.string().trim().max(200).optional(),
  projectKey: z.string().trim().max(64).optional(),
  tags: piNoteTagsFieldSchema.optional(),
});

/** 项目 CRUD schema（ADR-0085）：name 1–200、description 0–2000、status 四态。 */
export const piProjectCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  status: z.enum(PI_PROJECT_STATUSES).optional(),
});
export const piProjectUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
  status: z.enum(PI_PROJECT_STATUSES).optional(),
});

// ── 任务 schema ───────────────────────────────────────────────
export const PI_TASK_STATUSES = ["todo", "in_progress", "done"] as const;
export const PI_TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

/** 四档优先级对应的 DB 数值；保留 `ORDER BY priority DESC` 的排序语义。 */
export const PI_TASK_PRIORITY_VALUE: Record<PiTaskPriority, number> = {
  low: 0,
  medium: 3,
  high: 6,
  urgent: 9,
};

/** DB 数字转四档：1-3 归 medium、4-6 归 high、7 及以上归 urgent。 */
export function piTaskPriorityFromDb(value: number): PiTaskPriority {
  if (value >= 7) return "urgent";
  if (value >= 4) return "high";
  if (value >= 1) return "medium";
  return "low";
}

/**
 * `due_at` 的唯一写入口径（D04）。
 *
 * 库里同时存在过 `2026-11-21 23:59:59`、`2026-11-21T23:59:59Z`、`2026/12/01` 三种写法时，
 * 摘要与逾期筛选用的字符串比较会在第 11 个字符（空格 0x20 vs `T` 0x54）判错。
 * 这里统一归一成 `YYYY-MM-DD HH:MM:SS`（UTC，19 字符定长），空串归成 null（= 无截止）。
 */
const piDueAtSchema = z.string().trim().max(40).transform((value, context) => {
  if (value === "") return null;
  const normalized = normalizeDueAt(value);
  if (normalized === null) {
    context.addIssue({code: "custom", message: "invalid due_at format"});
    return z.NEVER;
  }
  return normalized;
});

/**
 * 必填时间字段（ADR-0094 D1 / R6）：`piDueAtSchema` 把空串转成 null，
 * 直接用在必填字段上会让 `""` 静默落 NULL、前端分组对 NULL 恒 false。
 * 这里在 transform 之后拒 null，空串与 null 一律 400。
 */
const piRequiredDueAtSchema = piDueAtSchema.refine((value): value is string => value !== null, {
  message: "time is required",
});

/**
 * start_at <= due_at 交叉校验（ADR-0094 D4 / R7）：两个字段都非空时比对归一化后的 T19
 * （定长 UTC 串可直接字典序比较）。只给其中一个字段时不校验——update 是 partial，
 * 只改开始日期时由调用方带着截止日期一起做完整校验更合适；这里挡住「同一批里给全了但反了」。
 */
function startBeforeDue(data: {startAt?: string | null; dueAt?: string | null}): boolean {
  const {startAt, dueAt} = data;
  return startAt == null || dueAt == null || startAt <= dueAt;
}

export const piTaskCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).optional(),
  priority: z.enum(PI_TASK_PRIORITIES).optional(),
  startAt: piRequiredDueAtSchema,
  dueAt: piRequiredDueAtSchema,
  taskType: z.enum(PI_TASK_TYPES).optional(),
  projectKey: z.string().trim().max(64).optional(),
}).refine(startBeforeDue, {message: "start_at must not be after due_at", path: ["startAt"]});

export const piTaskUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).optional(),
  status: z.enum(PI_TASK_STATUSES).optional(),
  priority: z.enum(PI_TASK_PRIORITIES).optional(),
  startAt: piDueAtSchema.nullable().optional(),
  dueAt: piDueAtSchema.nullable().optional(),
  taskType: z.enum(PI_TASK_TYPES).optional(),
  projectKey: z.string().trim().max(64).optional(),
}).refine(startBeforeDue, {message: "start_at must not be after due_at", path: ["startAt"]});

// ── 规则 schema ───────────────────────────────────────────────
/** 规则类型枚举（ADR-0089 新增 `executor`）。 */
export const PI_RULE_KINDS = [
  "reminder",
  "digest",
  "agent_prompt",
  "executor",
] as const;

/**
 * 任务模板校验（ADR-0090 D3）。
 */
export const piTaskTemplateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).optional(),
  priority: z.enum(PI_TASK_PRIORITIES).optional(),
  projectKey: z.string().trim().max(64).optional(),
  dueInDays: z.number().int().min(0).max(3650).optional(),
  period: z.enum(PI_TASK_TEMPLATE_PERIODS),
});

/** 执行器规则专属字段（create 用）。仅在 kind=executor 时由 handler 消费。 */
const piRuleExecutorCreateFields = {
  /** claim 模式：认领一条已存在任务（1:1）；`null` / 缺省 = 尚未绑定。 */
  linkedTaskId: z.string().trim().min(1).max(64).nullable().optional(),
  /** template 模式：到点按模板建任务（ADR-0090）；`null` / 缺省 = 不用模板。 */
  template: piTaskTemplateSchema.nullable().optional(),
};

export const piRuleCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(PI_RULE_KINDS).optional(),
  message: z.string().max(2000).optional(),
  scheduleSpec: z.string().trim().min(1).max(200),
  timezone: z.string().trim().max(64).optional(),
  enabled: z.boolean().optional(),
  ...piRuleExecutorCreateFields,
});

export const piRuleUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  kind: z.enum(PI_RULE_KINDS).optional(),
  message: z.string().max(2000).optional(),
  scheduleSpec: z.string().trim().min(1).max(200).optional(),
  timezone: z.string().trim().max(64).optional(),
  enabled: z.boolean().optional(),
  linkedTaskId: z.string().trim().min(1).max(64).nullable().optional(),
  template: piTaskTemplateSchema.nullable().optional(),
});

/**
 * 标记已读的两种 body 形状，二选一：单条 `{id}` 或全部 `{all:true}`。
 *
 * 用 union 收口校验：换成「两个可选字段 + handler 里手工判断」，`{}` 与 `{id:""}`
 * 会穿过 schema 进到业务层才报错，错误位置离调用方更远。
 */
export const piNotificationReadSchema = z.union([
  z.object({all: z.literal(true)}),
  z.object({id: z.string().trim().min(1)}),
]);

// ── 审计（pi_action_log）──────────────────────────────────────
/**
 * flag 五值：normal 正常写；supersede 退役旧行；delete 物理删除；cross_project 跨项目写
 * （枚举保留、无产出）；rollback 历史回滚行（ADR-0095 起不再写入，只读历史数据）。
 */
export type PiActionFlag = "normal" | "supersede" | "delete" | "cross_project" | "rollback";

export const PI_ACTION_FLAGS = [
  "normal",
  "supersede",
  "delete",
  "cross_project",
  "rollback",
] as const;

/**
 * source 四值：agent = 自动写工具；user = 后台人工（含历史回滚行）；cron = 定时触发
 * （枚举保留、无产出）；rule = 执行器跑完一轮后自动闭环（ADR-0091，区别于人确认的 `user`）。
 */
export type PiActionSource = "agent" | "user" | "cron" | "rule";

export const PI_ACTION_SOURCES = ["agent", "user", "cron", "rule"] as const;

/**
 * 会被审计的 4 张目标表（唯一真源）。`action-log.ts` 的快照列 map 用
 * `Record<PiAuditTargetTable, …>` 约束，键少了或多了都编译不过。
 */
export const PI_AUDIT_TARGET_TABLES = ["pi_fact", "pi_note", "pi_task", "pi_rule"] as const;

export type PiAuditTargetTable = typeof PI_AUDIT_TARGET_TABLES[number];

/** 目标表白名单判定（handler 的 400 校验与 store 的断言共用这一个谓词）。 */
export function isPiAuditTargetTable(value: string): value is PiAuditTargetTable {
  return (PI_AUDIT_TARGET_TABLES as readonly string[]).includes(value);
}

/**
 * 审计筛选里文本类参数（工具名 / 操作人 / 关键词）的统一上限。
 * 校验层截断与 store 层截断共用同一个数，避免两处各写一个 64 后走散。
 */
export const PI_AUDIT_FILTER_TEXT_MAX = 64;

export interface PiActionLog {
  id: string;
  /** 该次写入所属账号；列表是管理员全量视图，所以每行都带归属（ADR-0095 D2）。 */
  ownerUserId: string;
  /** 展示名：`auth_user.name` → `email` → 原始 id 三级回落。 */
  ownerLabel: string;
  tool: string;
  targetTable: string;
  targetId: string;
  /** 目标行写入前的快照 JSON；新增为 null。`flag=delete` 时是整行快照。 */
  beforeJson: string | null;
  afterJson: string | null;
  source: PiActionSource;
  flag: PiActionFlag;
  /** 历史回滚标记；ADR-0095 起不再写入，仅用于读旧数据。 */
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

/**
 * 第二种走「人工确认」的工具名（ADR-0089）：执行器干完活后提议把目标任务标 done。
 * `pi_pending_action.tool` 用它路由 confirm 分支——规则提议写 pi_rule，任务完成提议标 pi_task done。
 */
export const PI_TASK_COMPLETE_TOOL = "proposeTaskComplete";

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

/**
 * 任务完成提议的 payload 形状（ADR-0089，存 `pi_pending_action.payload`）。
 *
 * confirm 时用它校验目标任务仍是提议时看到的状态，防「提议之后任务被人改过」串味。
 * op 恒为 complete（Phase 1 只提议完成，不提议重开/改状态）。
 */
export interface PiTaskCompleteProposal {
  op: "complete";
  /** 提议者看到的目标任务状态，confirm 时比对。 */
  expected: {status: PiTaskStatus; completedAt: string | null};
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

// ── AI 提供商（pi_ai_provider，D7）────────────────────────────
/**
 * 名录外第三方 provider。Workers AI 固定第 1 顺位，不进这张表（ADR-0082）。
 * 密钥值加密存本表 `api_key_cipher`、只回显 `api_key_hint`（末四位），
 * 明文只经写请求体进入服务端、立即加密，任何一层都不落明文。
 * `apiKeyRef` 保留作兼容字段，新逻辑不依赖它对应一个 Worker Secret。
 */
export type PiAiApiType = "openai-completions" | "anthropic-messages";

export const PI_AI_API_TYPES = ["openai-completions", "anthropic-messages"] as const;

export interface PiAiProvider {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiType: PiAiApiType;
  apiKeyRef: string;
  /** 末四位提示（形如 `…abcd`），明文与密文都不出现在实体里。 */
  apiKeyHint: string;
  priority: number;
  enabled: boolean;
  lastError: string | null;
  lastErrorAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * 对话页「模型选择」下拉的一项：Workers AI 默认模型（`isDefault`）+ 启用的
 * 第三方 provider 各一行（provider 全站共享，ADR-0079）。`provider` 与 `id`
 * 原样回传给 setModel 端点。
 */
export interface PiModelOption {
  provider: string;
  id: string;
  label: string;
  isDefault: boolean;
}

/**
 * 全站共享的 agent 预设（ADR-0096）：超管配人设与工具子集，普通用户选用。
 * `toolNames` 是工具名字符串数组，装配时由 server 映射回 ToolRegistration 对象。
 *
 * `isDefault`（ADR-0098）：该行是全局默认，新建会话首条消息前套用。
 * `instructions` 是叠加在共享底座之上的附加段，空串表示只用底座人设（ADR-0099）。
 */
export interface PiAgentPreset {
  id: string;
  name: string;
  description: string;
  instructions: string;
  toolNames: string[];
  enabled: boolean;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * 对话页 agent 下拉的条目（ADR-0097）：只带展示字段。
 *
 * 全量 `PiAgentPreset` 含人设与工具清单，只有 `content:pi-agents:read` 能读；
 * 编辑角色持有的是 `content:pi-chat:read`，下拉走 `/ajax/pi/agent-options` 拿这份。
 */
export interface PiAgentOption {
  id: string;
  name: string;
  description: string;
}

/**
 * 会话当前的 agent 身份（ADR-0098）：存 `pi_session` 的 5 个专用列，不再写 ext1。
 * `presetId` 空串 = 内置默认；`switchedAt` 空串 = 该会话从未切换过身份。
 */
export interface PiAgentIdentity {
  presetId: string;
  presetName: string;
  fromPresetId: string;
  fromPresetName: string;
  switchedAt: string;
}

/** 人设长度上限：挡住整篇文档粘贴进 single textarea，22 工具的描述合计也在此量级。 */
export const PI_AGENT_INSTRUCTIONS_MAX = 8000;
export const PI_AGENT_NAME_MAX = 100;
export const PI_AGENT_DESCRIPTION_MAX = 500;
/** 单次提交的工具数上限（防超长载荷）；实际白名单 22 名在 server handler 校验。 */
export const PI_AGENT_TOOLS_MAX = 64;

/**
 * 对话工具的分类键（CONTEXT.md「工具分类」）。
 *
 * 放在 shared 让 server handler 与两个管理页共用同一类型；server 的 `PI_TOOL_CATEGORIES`
 * 用 `satisfies` 约束它，新增分类必须同步这里，否则 tsc 报错。
 */
export type PiToolCategory = "time" | "catalog" | "memory" | "task" | "proposal" | "weather";

/** 当前时间工具名：底座时间口径根基，锁定常开（不可禁）。 */
export const PI_TIME_TOOL_NAME = "timeNow";

export const PI_AI_PROVIDER_NAME_MAX = 100;
export const PI_AI_PROVIDER_URL_MAX = 500;
export const PI_AI_PROVIDER_MODEL_MAX = 200;
/** API key 明文上限，与 modelId 一致：够放主流厂商 key，挡住整段复制粘贴。 */
export const PI_AI_PROVIDER_KEY_MAX = 200;
export const PI_AI_PROVIDER_PRIORITY_MIN = 1;
export const PI_AI_PROVIDER_PRIORITY_MAX = 999;

/**
 * Secret 名的合法形状：Cloudflare 只要求「字母数字下划线」，大小写都收，
 * 上限 100 字符（写进下面的量词里）。本正则同时挡住「把密钥直接填进
 * api_key_ref」这种手滑——真实密钥普遍带连字符（`sk-proj-…`）或点号。
 */
export const PI_AI_PROVIDER_SECRET_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/u;

/**
 * SSRF 判据一：IPv4 字面量落在私网/回环/链路本地/CGNAT 段。
 *
 * WHATWG URL 已把 `2130706433`、`0x7f000001`、`0177.0.0.1` 这些写法归一成
 * 点分四段（实测三种都变成 `127.0.0.1`），所以这里只按归一等价比对即可。
 */
const PI_AI_BLOCKED_IPV4 = [
  /^127\./u,
  /^10\./u,
  /^172\.(1[6-9]|2\d|3[01])\./u,
  /^192\.168\./u,
  /^169\.254\./u,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u,
  /^0\./u,
] as const;

/**
 * SSRF 判据二：IPv6 字面量落在回环、ULA（fc00::/7）、链路本地（fe80::/10）
 * 或 IPv4-mapped 前缀。URL 解析器会把 IPv6 压成最短形式（`[fd00:0:…:1]`
 * 变 `[fd00::1]`），故按压缩后的前缀匹配。
 */
const PI_AI_BLOCKED_IPV6 = /^(?:::1$|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:|::ffff:)/u;

/** SSRF 判据三：内网专有名（尾点在下面统一剥掉再比对）。 */
const PI_AI_BLOCKED_HOSTNAME = [
  /^localhost$/u,
  /(?:^|\.)local$/u,
  /(?:^|\.)internal$/u,
] as const;

/**
 * `base_url` 安全校验：仅 https，且 hostname 不在内网/回环/链路本地范围内。
 *
 * 尾点在这里统一剥掉：`localhost.` 是 `localhost` 的根区全限定写法，DNS 解析
 * 结果完全相同，不剥就能绕过下面全部正则。
 *
 * 数据库里已有的行也要过这一关（`buildModels` 会再校验一次），因为行可能是
 * 迁移或人工 SQL 写进来的，写入时的校验不能作为唯一防线。
 */
export function isSafePiProviderUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  // 带凭据的 URL 会把密钥写进请求行与日志，直接拒。
  if (url.username !== "" || url.password !== "") return false;
  const host = url.hostname.toLowerCase();
  if (host.startsWith("[")) return !PI_AI_BLOCKED_IPV6.test(host.slice(1, -1));
  const name = host.replace(/\.+$/u, "");
  if (PI_AI_BLOCKED_IPV4.some((pattern) => pattern.test(name))) return false;
  return !PI_AI_BLOCKED_HOSTNAME.some((pattern) => pattern.test(name));
}

const piAiProviderBaseFields = {
  name: z.string().trim().min(1).max(PI_AI_PROVIDER_NAME_MAX),
  // 解析期就拦非 https 与内网 host；写入路径不必再判一次同样的规则。
  baseUrl: z.string().trim().min(1).max(PI_AI_PROVIDER_URL_MAX)
    .refine(isSafePiProviderUrl, {message: "base_url must be a public https endpoint"}),
  modelId: z.string().trim().min(1).max(PI_AI_PROVIDER_MODEL_MAX),
  apiType: z.enum(PI_AI_API_TYPES).optional(),
  // ADR-0082：key 加密存本库，Secret 名降级为兼容字段，二者都不强制。
  // 启用态「至少有一个可用 key 来源」由写入 handler 校验（schema 不表达跨字段约束）。
  apiKeyRef: z.string().trim().regex(PI_AI_PROVIDER_SECRET_PATTERN).optional(),
  apiKey: z.string().trim().min(1).max(PI_AI_PROVIDER_KEY_MAX).optional(),
  priority: z.number().int().min(PI_AI_PROVIDER_PRIORITY_MIN)
    .max(PI_AI_PROVIDER_PRIORITY_MAX).optional(),
  enabled: z.boolean().optional(),
};

/**
 * `strict()` 挡住密钥明文字段以外的拼错字段：多传 `secret` / `key` / `token`
 * 直接校验失败，不会静默丢弃后继续写库。唯一放开的明文字段是 `apiKey`，
 * 服务端收到后立即加密，任何响应都不回显它。
 */
export const piAiProviderCreateSchema = z.object(piAiProviderBaseFields).strict();

export const piAiProviderUpdateSchema = z.object(piAiProviderBaseFields).partial().strict();

export const piAiProviderToggleSchema = z.object({enabled: z.boolean()}).strict();

/**
 * agent 预设的载荷形状（ADR-0096）。工具名白名单**不在这里校验**——
 * `PI_TOOL_NAMES` 在 server 层，shared 不能向下依赖；白名单由 server handler
 * 对 23 个唯一名做正面清单校验后拒 400。schema 只挡空串与超长数组。
 */
export const piAgentPresetCreateSchema = z.object({
  name: z.string().trim().min(1).max(PI_AGENT_NAME_MAX),
  description: z.string().trim().max(PI_AGENT_DESCRIPTION_MAX).optional(),
  // 允许空串：附加段为空即「只用共享底座人设」，默认助手行就是这个形态（ADR-0099）。
  instructions: z.string().trim().max(PI_AGENT_INSTRUCTIONS_MAX),
  toolNames: z.array(z.string().trim().min(1)).max(PI_AGENT_TOOLS_MAX),
  enabled: z.boolean().optional(),
}).strict();

export const piAgentPresetUpdateSchema = piAgentPresetCreateSchema.partial().strict();

export const piAgentPresetToggleSchema = z.object({enabled: z.boolean()}).strict();

/**
 * 共享底座人设更新（ADR-0100）：只收 instructions 一个字段。
 *
 * 允许空串 = 管理员主动清空底座（此后所有 agent 只用各自附加段）。库无行时
 * 读侧回落代码常量 SYSTEM_PROMPT，所以「清空」和「从未保存」语义不同：前者
 * 真的没有底座，后者用代码默认值。
 */
export const piBasePersonaUpdateSchema = z.object({
  instructions: z.string().trim().max(PI_AGENT_INSTRUCTIONS_MAX),
}).strict();

/**
 * Pi 工具全局启用切换（用户 2026-11-26 拍板「先做工具」）：只收 enabled 一个字段。
 *
 * `name` 走 URL 路径参数（与 agent 预设 toggle 同款），body 只带目标态。`timeNow`
 * 不可禁的特例在 handler 层拦（Zod 只校验形状，不掺业务规则）。
 */
export const piToolToggleSchema = z.object({enabled: z.boolean()}).strict();

export const piAgentSelectSchema = z.object({
  presetId: z.string().trim().min(1),
}).strict();

/** 对话页手动选模型：provider 与 id 必须同时给（缺一即 400，避免半截选择）。 */
export const piModelSelectSchema = z.object({
  provider: z.string().trim().min(1).max(64),
  id: z.string().trim().min(1).max(PI_AI_PROVIDER_MODEL_MAX),
}).strict();
