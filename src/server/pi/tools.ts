/**
 * Pi 助手工具层（ADR-0077 D3）：13 只读 + 5 自动写 + 1 规则特例，共 19 个工具。
 *
 * 三条硬约束：
 * 1. **账号隔离靠闭包**——`ownerUserId` 由 DO 在装配时传入并固化，19 个工具的参数
 *    schema 里**没有** ownerUserId 字段，模型无法通过参数越权读写别的账号。
 * 2. **只查 7 张内容表 + `pi_*` 业务表**，不碰 `items` / `channels` / `ext_category` /
 *    `ext_book_stats` / `ext_book_status`（对照 `check-front-site-decoupling.ts:76-103` 的
 *    禁用表与 `CONTENT_TABLES` 正面清单）。`ming_ci` 属正面清单但 19 个工具清单里没有
 *    名词工具，故不查。
 * 3. **自动写不单独成事务**——目标表写 + `prepareActionLog` + `prepareUsage` 塞进同一个
 *    `db.batch`，任一步失败整批回滚；`flag` 由 `resolveFlag()` 判定。
 *
 * 索引口径（本地库实测行数）：`book_chapter` 445 / `book_chapter_body` 8066 /
 * `fang_yao` 804 / `fang_yao_body` 2025 / `zhong_yao` 172 上的查询**必须走索引**；
 * `book_info` 12 行、`ming_ci` 17 行属 ≤101 的小表，全扫比走索引更快，允许 LIKE。
 * 名称检索一律走「前缀区间」（`name >= ? AND name < ?`）：它能吃到
 * `book_info_book_name` / `fang_yao_name` / `zhong_yao_name` 索引，中缀通配对
 * `LIKE '%x%'` 则只能全扫。
 */

import {defineExtension, defineTool, section} from "@earendil-works/pi-durable";
import type {Registry} from "@earendil-works/pi-durable";
import {bool, int, obj, oneOf, opt, str} from "@earendil-works/pi-schema";
import {randomShortUUID} from "@/shared/StringUtils";
import {normalizeDueAt} from "@/shared/PiDueAt";
import {toFtsPhrase} from "@/shared/ItemSearchSql";
import {
  PI_RULE_KINDS,
  PI_TASK_PRIORITIES,
  PI_TASK_PRIORITY_VALUE,
  PI_TASK_STATUSES,
  type PiRuleKind,
  type PiRuleProposal,
  type PiTaskPriority,
  piTaskPriorityFromDb,
} from "@/shared/Pi";
import type {PiDb, PiDbPreparedStatement} from "./types";
import {nowIso, prepareUsage} from "./store";
import {prepareActionLog, resolveFlag, snapshotRow} from "./action-log";
import {fieldsFromRuleRow, proposeRuleChange as proposeRuleChangeAction} from "./pending-actions";
import {PI_ERRORS} from "./errors";
import {AppError} from "@/shared/errors";

/** 扩展名：registry 内唯一；`HarnessSettings.extensions` 缺省时「已安装即选中」。 */
export const PI_TOOL_EXTENSION = "pi.tools";

/** 19 个工具的名单（测试与文档的单一真源）。 */
export const PI_TOOL_NAMES = [
  "catalogSearchBooks",
  "catalogGetBook",
  "catalogListChapters",
  "catalogGetReceipt",
  "catalogGetFang",
  "catalogGetFangBody",
  "catalogGetYao",
  "factSearch",
  "factGet",
  "noteSearch",
  "noteGet",
  "taskList",
  "ruleList",
  "writeFact",
  "writeFactCorrect",
  "writeNote",
  "writeTask",
  "writeTaskComplete",
  "proposeRuleChange",
] as const;

const LIST_LIMIT = 20;
const BODY_LIMIT = 4000;

/** 「旧行已被本调用转为 historical 且指向新行」的守卫：writeFactCorrect 的新行 INSERT 与审计共用同一条件。 */
const FACT_SUPERSEDED_GUARD_SQL =
  "EXISTS (SELECT 1 FROM pi_fact WHERE owner_user_id = ? AND id = ? AND superseded_by = ?)";

export interface PiToolContext {
  readonly db: PiDb;
  /** 闭包固化的账号 id；不来自模型参数。 */
  readonly ownerUserId: string;
}

function text(value: string) {
  return [{type: "text" as const, text: value}];
}

/** 前缀区间上界：U+10FFFF 的 UTF-8 字节大于任何字符，BINARY collation 下就是「以 q 开头的所有串」的上界。 */
function prefixUpperBound(prefix: string): string {
  return `${prefix}\u{10FFFF}`;
}

function clampText(value: string | null | undefined, limit = BODY_LIMIT): string {
  if (!value) return "";
  return value.length <= limit ? value : `${value.slice(0, limit)}…（已截断 ${
    value.length - limit
  } 字）`;
}

async function all(
  db: PiDb,
  sql: string,
  binds: unknown[],
): Promise<Record<string, unknown>[]> {
  const result = await db.prepare(sql).bind(...binds).all();
  return result.results ?? [];
}

/** 5 个自动写工具的共用尾部：审计 + 用量塞进同一 batch。
 *
 *  `guard` 只在本次业务写真正生效时才让这两条写入生效——否则并发第二次调用会留下
 *  「审计说写成功、目标表其实没动」的假记录。 */
function auditAndUsage(
  context: PiToolContext,
  now: string,
  entry: {
    tool: string;
    targetTable: string;
    targetId: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  },
  guard?: {sql: string; binds: unknown[]},
): PiDbPreparedStatement[] {
  return [
    prepareActionLog(context.db, {
      ownerUserId: context.ownerUserId,
      tool: entry.tool,
      targetTable: entry.targetTable,
      targetId: entry.targetId,
      beforeJson: snapshotRow(entry.targetTable, entry.before),
      afterJson: snapshotRow(entry.targetTable, entry.after),
      source: "agent",
      flag: resolveFlag(entry.tool),
    }, now, undefined, guard),
    prepareUsage(
      context.db,
      context.ownerUserId,
      {toolCalls: 1},
      {day: now.slice(0, 10), guard},
    ),
  ];
}

// ── 只读：书目 / 卷章 / 方药 / 中药 ────────────────────────────

function catalogTools(context: PiToolContext) {
  const {db} = context;

  const searchBooks = defineTool({
    name: "catalogSearchBooks",
    description: "按书名或作者关键词检索书目（书名、作者、成书时间、总卷章数）。",
    parameters: obj({
      query: str({description: "书名或作者关键词", minLength: 1, maxLength: 50}),
    }),
    replay: "safe",
    execute: async (args) => {
      const like = `%${args.query}%`;
      // d1scan:ignore book_info 本地实测 12 行（≤101 小表），双字段 LIKE 全扫 12 行 < 1 页。
      const rows = await all(db,
        "SELECT id, book_name, author, cheng_shu, chapter, case_division FROM book_info " +
          "WHERE deleted_at IS NULL AND is_enable = 1 AND (book_name LIKE ? OR author LIKE ?) " +
          "ORDER BY book_no LIMIT ?",
        [like, like, LIST_LIMIT]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });

  const getBook = defineTool({
    name: "catalogGetBook",
    description: "按书目 id 取单本书的完整信息。",
    parameters: obj({id: str({description: "book_info.id", minLength: 1, maxLength: 11})}),
    replay: "safe",
    execute: async (args) => {
      // d1scan:ignore 主键 id 点查，单行；book_info 本地 12 行。
      const row = await db.prepare(
        "SELECT * FROM book_info WHERE id = ? AND deleted_at IS NULL AND is_enable = 1",
      ).bind(args.id).first();
      return {
        output: text(row ? JSON.stringify(row) : "未找到该书目。"),
        details: {found: row !== null},
      };
    },
  });

  const listChapters = defineTool({
    name: "catalogListChapters",
    description: "列出一本书的卷章标题（按 chapter_no 升序）。",
    parameters: obj({
      bookId: str({description: "book_info.id", minLength: 1, maxLength: 11}),
    }),
    replay: "safe",
    execute: async (args) => {
      // d1scan:ignore 走 book_chapter_book_no (source_book_id, chapter_no)，左前缀 + 有序输出。
      const rows = await all(db,
        "SELECT id, chapter_no, chapter_header FROM book_chapter " +
          "WHERE source_book_id = ? AND deleted_at IS NULL AND is_enable = 1 " +
          "ORDER BY chapter_no LIMIT 200",
        [args.bookId]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });

  const getReceipt = defineTool({
    name: "catalogGetReceipt",
    description: "取某卷章的正文条目（必须给 chapterId；可按 receiptNo 游标向前翻页）。",
    parameters: obj({
      chapterId: str({description: "book_chapter.id", minLength: 1, maxLength: 11}),
      afterReceiptNo: opt(int({description: "只取 receipt_no 大于该值的条目", minimum: 0})),
      limit: opt(int({description: "条数上限，默认 5，最多 20", minimum: 1, maximum: 20})),
    }),
    replay: "safe",
    execute: async (args) => {
      const limit = args.limit ?? 5;
      // d1scan:ignore 强制 book_chapter_id 左前缀，走 book_chapter_body_receipt (book_chapter_id, receipt_no)。
      const rows = await all(db,
        "SELECT receipt_no, section_text, section_note, fang_ji FROM book_chapter_body " +
          "WHERE book_chapter_id = ? AND receipt_no > ? ORDER BY receipt_no LIMIT ?",
        [args.chapterId, args.afterReceiptNo ?? -1, limit]);
      const shaped = rows.map((row) => ({
        ...row,
        section_text: clampText(row.section_text as string | null),
      }));
      return {output: text(JSON.stringify(shaped)), details: {count: rows.length}};
    },
  });

  const getFang = defineTool({
    name: "catalogGetFang",
    description: "按方名前缀或来源书名检索方剂（方名、组分、用法、原文）。",
    parameters: obj({
      namePrefix: opt(str({description: "方名前缀，走 fang_name 索引", minLength: 1, maxLength: 20})),
      bookLegacyId: opt(str({
        description: "来源书 legacy id，走 source_book_legacy_id 索引", minLength: 1, maxLength: 64,
      })),
    }),
    replay: "safe",
    execute: async (args) => {
      if (!args.namePrefix && !args.bookLegacyId) {
        throw new AppError(PI_ERRORS.invalidInput, 400);
      }
      const rows = args.namePrefix
        // d1scan:ignore 走 fang_yao_name 前缀区间（>= / <），不中缀通配。
        ? await all(db,
          "SELECT id, fang_no, fang_name, yao_list, fang_drink_num FROM fang_yao " +
            "WHERE fang_name >= ? AND fang_name < ? AND deleted_at IS NULL AND is_enable = 1 " +
            "ORDER BY fang_name LIMIT ?",
          [args.namePrefix, prefixUpperBound(args.namePrefix), LIST_LIMIT])
        // d1scan:ignore 走 fang_yao_source_book (source_book_legacy_id)。
        : await all(db,
          "SELECT id, fang_no, fang_name, yao_list, fang_drink_num FROM fang_yao " +
            "WHERE source_book_legacy_id = ? AND deleted_at IS NULL AND is_enable = 1 " +
            "ORDER BY fang_no LIMIT ?",
          [args.bookLegacyId, LIST_LIMIT]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });

  const getFangBody = defineTool({
    name: "catalogGetFangBody",
    description: "取一个方剂的组成（药名、用量、炮制，按 position 升序）。",
    parameters: obj({
      fangId: str({description: "fang_yao.id", minLength: 1, maxLength: 11}),
    }),
    replay: "safe",
    execute: async (args) => {
      // d1scan:ignore 走 fang_yao_body_position (fang_yao_id, position)，有序输出。
      const rows = await all(db,
        "SELECT position, show_name, amount, extra_process, weight FROM fang_yao_body " +
          "WHERE fang_yao_id = ? ORDER BY position LIMIT 100",
        [args.fangId]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });

  const getYao = defineTool({
    name: "catalogGetYao",
    description: "按中药名前缀检索中药条目（别名、正文、分类）。",
    parameters: obj({
      namePrefix: str({description: "中药名前缀，走 zhong_yao_name 索引", minLength: 1, maxLength: 20}),
    }),
    replay: "safe",
    execute: async (args) => {
      // d1scan:ignore 走 zhong_yao_name 前缀区间，LIMIT 收口。
      const rows = await all(db,
        "SELECT id, zhong_yao_no, zhong_yao_name, zhong_yao_bei_ming, zhong_yao_list FROM zhong_yao " +
          "WHERE zhong_yao_name >= ? AND zhong_yao_name < ? AND deleted_at IS NULL AND is_enable = 1 " +
          "ORDER BY zhong_yao_name LIMIT ?",
        [args.namePrefix, prefixUpperBound(args.namePrefix), LIST_LIMIT]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });

  return [searchBooks, getBook, listChapters, getReceipt, getFang, getFangBody, getYao];
}

// ── 只读：记忆 / 笔记 / 任务 / 规则（6 个业务读）────────────────

function businessReadTools(context: PiToolContext) {
  const {db, ownerUserId} = context;

  const factSearch = defineTool({
    name: "factSearch",
    description: "在自己的长期记忆里检索事实（只返回 active，含待确认与历史需另查）。",
    parameters: obj({
      query: str({description: "关键词（逐字分词后短语匹配）", minLength: 1, maxLength: 100}),
    }),
    replay: "safe",
    execute: async (args) => {
      const phrase = toFtsPhrase(args.query);
      // d1scan:ignore pi_fact_fts 是 FTS5 虚表（MATCH 走倒排索引），JOIN 侧按主键回表。
      const rows = await all(db,
        "SELECT f.id, f.content, f.category, f.status, f.valid_from FROM pi_fact_fts s " +
          "JOIN pi_fact f ON f.id = s.fact_id " +
          "WHERE pi_fact_fts MATCH ? AND f.owner_user_id = ? AND f.status = 'active' " +
          "ORDER BY rank LIMIT 8",
        [phrase, ownerUserId]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });

  const factGet = defineTool({
    name: "factGet",
    description: "按 id 取一条记忆事实的完整内容与状态。",
    parameters: obj({id: str({description: "pi_fact.id", minLength: 1, maxLength: 11})}),
    replay: "safe",
    execute: async (args) => {
      // d1scan:ignore 主键 (owner_user_id, id) 点查，单行。
      const row = await db.prepare(
        "SELECT * FROM pi_fact WHERE owner_user_id = ? AND id = ?",
      ).bind(ownerUserId, args.id).first();
      return {
        output: text(row ? JSON.stringify(row) : "未找到该事实。"),
        details: {found: row !== null},
      };
    },
  });

  const noteSearch = defineTool({
    name: "noteSearch",
    description: "在自己的笔记里检索（逐字分词短语匹配）。",
    parameters: obj({
      query: str({description: "关键词", minLength: 1, maxLength: 100}),
    }),
    replay: "safe",
    execute: async (args) => {
      const phrase = toFtsPhrase(args.query);
      // d1scan:ignore pi_note_fts 是 FTS5 虚表（MATCH 走倒排索引），JOIN 侧按主键回表。
      const rows = await all(db,
        "SELECT n.id, n.title, n.project_key, n.updated_at FROM pi_note_fts s " +
          "JOIN pi_note n ON n.id = s.note_id " +
          "WHERE pi_note_fts MATCH ? AND n.owner_user_id = ? " +
          "ORDER BY rank LIMIT 8",
        [phrase, ownerUserId]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });

  const noteGet = defineTool({
    name: "noteGet",
    description: "按 id 取一篇笔记的正文。",
    parameters: obj({id: str({description: "pi_note.id", minLength: 1, maxLength: 11})}),
    replay: "safe",
    execute: async (args) => {
      // d1scan:ignore 主键 (owner_user_id, id) 点查，单行。
      const row = await db.prepare(
        "SELECT id, title, content, project_key, updated_at FROM pi_note " +
          "WHERE owner_user_id = ? AND id = ?",
      ).bind(ownerUserId, args.id).first();
      return {
        output: text(row ? JSON.stringify({...row, content: clampText(row.content as string)}) : "未找到该笔记。"),
        details: {found: row !== null},
      };
    },
  });

  const taskList = defineTool({
    name: "taskList",
    description: "列出自己的任务（默认只列未完成，按到期时间升序）。",
    parameters: obj({
      status: opt(oneOf([...PI_TASK_STATUSES, "open"] as const, {
        description: "todo / in_progress / done；open 表示所有未完成，默认 open",
      })),
    }),
    replay: "safe",
    execute: async (args) => {
      const status = args.status ?? "open";
      // d1scan:ignore 走 pi_task_owner (owner_user_id, status, due_at)，等值前缀 + 有序输出。
      // open = 所有未完成（todo+in_progress）；否则按单状态精确过滤。两分支列与排序一致，只 WHERE 与绑定不同。
      const bind = status === "open"
        ? [ownerUserId, LIST_LIMIT]
        : [ownerUserId, status, LIST_LIMIT];
      const rows = await all(db,
        "SELECT id, title, status, priority, due_at, project_key FROM pi_task " +
          (status === "open"
            ? "WHERE owner_user_id = ? AND status IN ('todo', 'in_progress') "
            : "WHERE owner_user_id = ? AND status = ? ") +
          "ORDER BY due_at, priority DESC LIMIT ?",
        bind);
      const entries = rows.map((row) => ({
        ...row,
        priority: piTaskPriorityFromDb(Number(row.priority ?? 0)),
      }));
      return {output: text(JSON.stringify(entries)), details: {count: entries.length}};
    },
  });

  const ruleList = defineTool({
    name: "ruleList",
    description: "列出自己的提醒规则（默认只列启用的，含排期与上次触发时间）。",
    parameters: obj({
      enabledOnly: opt(bool({description: "是否只列启用的，默认 true"})),
    }),
    replay: "safe",
    execute: async (args) => {
      const enabledOnly = args.enabledOnly !== false;
      // d1scan:ignore 走 pi_rule_owner (owner_user_id, enabled, next_run_at)。
      const rows = enabledOnly
        ? await all(db,
          "SELECT id, name, kind, schedule_spec, timezone, next_run_at, run_count FROM pi_rule " +
            "WHERE owner_user_id = ? AND enabled = 1 " +
            "ORDER BY next_run_at LIMIT ?",
          [ownerUserId, LIST_LIMIT])
        : await all(db,
          // d1scan:ignore 走 pi_rule_owner (owner_user_id, enabled, next_run_at) 左前缀，LIMIT 收口。
          "SELECT id, name, kind, schedule_spec, timezone, enabled, next_run_at, run_count FROM pi_rule " +
            "WHERE owner_user_id = ? ORDER BY updated_at DESC LIMIT ?",
          [ownerUserId, LIST_LIMIT]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });

  return [factSearch, factGet, noteSearch, noteGet, taskList, ruleList];
}

// ── 自动写：5 个 ─────────────────────────────────────────────

function writeTools(context: PiToolContext) {
  const {db, ownerUserId} = context;

  const writeFact = defineTool({
    name: "writeFact",
    description: "把一条值得长期记住的事实写进记忆（自动记审计日志，可在后台回滚）。",
    parameters: obj({
      content: str({description: "事实正文", minLength: 1, maxLength: 2000}),
      category: opt(str({description: "分类，如 preference/project/person", maxLength: 64})),
    }),
    execute: async (args) => {
      const id = randomShortUUID();
      const now = nowIso();
      const row = {
        content: args.content,
        category: args.category ?? "",
        source: "agent",
        status: "active",
        superseded_by: null,
        valid_from: now,
        valid_until: null,
      };
      // 纯 INSERT（随机 id）：约束冲突时 D1 直接抛错，不存在 0 行写入的返回路径。
      await db.batch([
        db.prepare(
          "INSERT INTO pi_fact (id, owner_user_id, content, category, source, status, valid_from, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, 'agent', 'active', ?, ?, ?)",
        ).bind(id, ownerUserId, row.content, row.category, now, now, now),
        ...auditAndUsage(context, now, {
          tool: "writeFact", targetTable: "pi_fact", targetId: id, before: null, after: row,
        }),
      ]);
      return {output: text(`已记住（id=${id}）。`), details: {id}};
    },
  });

  const writeFactCorrect = defineTool({
    name: "writeFactCorrect",
    description: "纠正一条已有事实：新建一条 active 事实并把旧行转为历史（自动记审计，flag=supersede）。",
    parameters: obj({
      factId: str({description: "被纠正的 pi_fact.id", minLength: 1, maxLength: 11}),
      content: str({description: "纠正后的正文", minLength: 1, maxLength: 2000}),
      category: opt(str({description: "分类", maxLength: 64})),
    }),
    execute: async (args) => {
      const old = await db.prepare(
        "SELECT content, category, source, status, superseded_by, valid_from, valid_until FROM pi_fact " +
          "WHERE owner_user_id = ? AND id = ? AND status = 'active'",
      ).bind(ownerUserId, args.factId).first();
      if (!old) throw new AppError(PI_ERRORS.notFound, 404);

      const id = randomShortUUID();
      const now = nowIso();
      const created = {
        content: args.content,
        category: args.category ?? String(old.category ?? ""),
        source: "correction",
        status: "active",
        superseded_by: null,
        valid_from: now,
        valid_until: null,
      };
      // 审计的 target 是**旧行**，所以 after 取旧行的写入后状态（historical + 指向新行）。
      // 若改记新行内容，after_json 与目标行的当前快照永远对不上，回滚守卫会恒定失败。
      const oldAfter = {
        ...old,
        status: "historical",
        superseded_by: id,
        valid_until: now,
      };
      const results = await db.batch([
        // 先认领旧行；新行与审计只在认领成立时才写，避免并发第二次留下孤立 active 行。
        db.prepare(
          "UPDATE pi_fact SET status = 'historical', superseded_by = ?, valid_until = ?, updated_at = ? " +
            "WHERE owner_user_id = ? AND id = ? AND status = 'active'",
        ).bind(id, now, now, ownerUserId, args.factId),
        db.prepare(
          "INSERT INTO pi_fact (id, owner_user_id, content, category, source, status, valid_from, created_at, updated_at) " +
            `SELECT ?, ?, ?, ?, 'correction', 'active', ?, ?, ? WHERE ${FACT_SUPERSEDED_GUARD_SQL}`,
        ).bind(
          id, ownerUserId, created.content, created.category, now, now, now,
          ownerUserId, args.factId, id,
        ),
        ...auditAndUsage(context, now, {
          tool: "writeFactCorrect", targetTable: "pi_fact", targetId: args.factId,
          before: old, after: oldAfter,
        }, {
          sql: FACT_SUPERSEDED_GUARD_SQL,
          binds: [ownerUserId, args.factId, id],
        }),
      ]);
      if ((results[0]?.meta?.changes ?? 0) === 0) {
        throw new AppError(PI_ERRORS.notFound, 404);
      }
      return {output: text(`已纠正（新 id=${id}，旧 id=${args.factId} 转历史）。`), details: {id}};
    },
  });

  const writeNote = defineTool({
    name: "writeNote",
    description: "新建一篇笔记（自动记审计日志）。",
    parameters: obj({
      title: str({description: "标题", minLength: 1, maxLength: 200}),
      content: opt(str({description: "正文", maxLength: 100_000})),
      projectKey: opt(str({description: "所属项目键", maxLength: 64})),
    }),
    execute: async (args) => {
      const id = randomShortUUID();
      const now = nowIso();
      const row = {
        title: args.title,
        content: args.content ?? "",
        project_key: args.projectKey ?? "",
        update_note: "",
      };
      // 纯 INSERT（随机 id）：约束冲突时 D1 直接抛错，不存在 0 行写入的返回路径。
      await db.batch([
        db.prepare(
          "INSERT INTO pi_note (id, owner_user_id, title, content, project_key, update_note, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, '', ?, ?)",
        ).bind(id, ownerUserId, row.title, row.content, row.project_key, now, now),
        ...auditAndUsage(context, now, {
          tool: "writeNote", targetTable: "pi_note", targetId: id, before: null, after: row,
        }),
      ]);
      return {output: text(`已建笔记（id=${id}）。`), details: {id}};
    },
  });

  const writeTask = defineTool({
    name: "writeTask",
    description: "新建一条任务（自动记审计日志）。",
    parameters: obj({
      title: str({description: "任务标题", minLength: 1, maxLength: 200}),
      description: opt(str({description: "补充说明", maxLength: 5000})),
      dueAt: opt(str({
        description: "截止时间（UTC），形如 2026-12-01 09:00:00 或 2026-12-01（当日 0 点）",
        maxLength: 40,
      })),
      priority: opt(oneOf(PI_TASK_PRIORITIES, {
        description: "优先级：low / medium / high / urgent，默认 low",
      })),
      projectKey: opt(str({description: "所属项目键", maxLength: 64})),
    }),
    execute: async (args) => {
      const id = randomShortUUID();
      const now = nowIso();
      const priority: PiTaskPriority = args.priority ?? "low";
      // 与后台表单 / Zod schema 同一口径（D04）：非规范写法归一成 `YYYY-MM-DD HH:MM:SS`（UTC），
      // 无法解析直接拒，不把 2026/12/01 这种值写进库（摘要与逾期筛选会静默漏掉它）。
      const dueAt = args.dueAt === undefined ? null : normalizeDueAt(args.dueAt);
      if (args.dueAt !== undefined && dueAt === null) {
        throw new Error("dueAt 无法解析，请用 2026-12-01 或 2026-12-01 09:00:00（UTC）");
      }
      const row = {
        title: args.title,
        description: args.description ?? "",
        status: "todo",
        priority: PI_TASK_PRIORITY_VALUE[priority],
        due_at: dueAt,
        project_key: args.projectKey ?? "",
        completed_at: null,
      };
      // 纯 INSERT（随机 id）：约束冲突时 D1 直接抛错，不存在 0 行写入的返回路径。
      await db.batch([
        db.prepare(
          "INSERT INTO pi_task (id, owner_user_id, title, description, status, priority, due_at, project_key, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?)",
        ).bind(
          id, ownerUserId, row.title, row.description, row.priority,
          row.due_at, row.project_key, now, now,
        ),
        ...auditAndUsage(context, now, {
          tool: "writeTask", targetTable: "pi_task", targetId: id, before: null, after: row,
        }),
      ]);
      return {output: text(`已建任务（id=${id}）。`), details: {id}};
    },
  });

  const writeTaskComplete = defineTool({
    name: "writeTaskComplete",
    description: "把一条任务标记完成（自动记审计日志；已完成的再调一次不重复写）。",
    parameters: obj({id: str({description: "pi_task.id", minLength: 1, maxLength: 11})}),
    execute: async (args) => {
      const before = await db.prepare(
        "SELECT title, description, status, priority, due_at, project_key, completed_at FROM pi_task " +
          "WHERE owner_user_id = ? AND id = ?",
      ).bind(ownerUserId, args.id).first();
      if (!before) throw new AppError(PI_ERRORS.notFound, 404);
      if (String(before.status) === "done") {
        return {output: text("该任务已经是完成状态。"), details: {id: args.id, changed: false}};
      }
      const now = nowIso();
      const after = {...before, status: "done", completed_at: now};
      const results = await db.batch([
        db.prepare(
          "UPDATE pi_task SET status = 'done', completed_at = ?, updated_at = ? " +
            "WHERE owner_user_id = ? AND id = ? AND completed_at IS NULL",
        ).bind(now, now, ownerUserId, args.id),
        // 审计与用量只在这次 UPDATE 真的改了行时才写：并发第二次调用不能留假记录。
        ...auditAndUsage(context, now, {
          tool: "writeTaskComplete", targetTable: "pi_task", targetId: args.id,
          before, after,
        }, {
          sql: "EXISTS (SELECT 1 FROM pi_task WHERE owner_user_id = ? AND id = ? AND completed_at = ?)",
          binds: [ownerUserId, args.id, now],
        }),
      ]);
      return {
        output: text((results[0]?.meta?.changes ?? 0) > 0 ? "已标记完成。" : "该任务已经是完成状态。"),
        details: {id: args.id, changed: (results[0]?.meta?.changes ?? 0) > 0},
      };
    },
  });

  return [writeFact, writeFactCorrect, writeNote, writeTask, writeTaskComplete];
}

// ── 规则特例：1 个 ────────────────────────────────────────────

function ruleProposalTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "proposeRuleChange",
    description:
      "提议新增/修改/删除一条提醒规则。不会立即写库：生成一条待确认动作，由人在后台「规则待确认」里确认后生效（TTL 14 天）。",
    parameters: obj({
      op: str({description: "create / update / delete", minLength: 6, maxLength: 6}),
      targetId: opt(str({description: "update / delete 时的 pi_rule.id", maxLength: 11})),
      name: opt(str({description: "规则名（create/update 必填）", maxLength: 200})),
      kind: opt(str({description: "reminder / digest / agent_prompt", maxLength: 16})),
      message: opt(str({description: "提醒文案", maxLength: 2000})),
      scheduleSpec: opt(str({
        description: "排期，如 every:60 / daily:09:00 / weekly:1:09:00 / monthly:1:09:00 / once:2026-12-01T09:00",
        maxLength: 200,
      })),
      timezone: opt(str({description: "时区，只支持 UTC 与 Asia/Shanghai", maxLength: 64})),
      enabled: opt(bool({description: "是否启用，默认 true"})),
      preview: opt(str({description: "给确认人看的一句话变更说明", maxLength: 2000})),
    }),
    execute: async (args) => {
      const op = args.op;
      if (op !== "create" && op !== "update" && op !== "delete") {
        throw new AppError(PI_ERRORS.invalidInput, 400);
      }
      const current = op === "create" || !args.targetId
        ? null
        : await db.prepare(
          "SELECT name, kind, message, schedule_spec, timezone, enabled, next_run_at, updated_at FROM pi_rule " +
            "WHERE owner_user_id = ? AND id = ?",
        ).bind(ownerUserId, args.targetId).first();
      if (op !== "create" && !current) throw new AppError(PI_ERRORS.notFound, 404);

      if (args.kind !== undefined && !PI_RULE_KINDS.includes(args.kind as PiRuleKind)) {
        throw new AppError(PI_ERRORS.invalidInput, 400);
      }
      const kind = (args.kind as PiRuleKind | undefined) ?? "reminder";
      const proposal: PiRuleProposal = {
        op,
        fields: op === "delete"
          ? null
          : {
            name: args.name ?? "",
            kind,
            message: args.message ?? "",
            scheduleSpec: args.scheduleSpec ?? "",
            timezone: args.timezone ?? "Asia/Shanghai",
            enabled: args.enabled !== false,
          },
        expected: current ? fieldsFromRuleRow(current) : null,
      };
      const id = randomShortUUID();
      const action = await proposeRuleChangeAction(db, ownerUserId, id, {
        tool: "proposeRuleChange",
        targetId: args.targetId ?? null,
        proposal,
        preview: args.preview ?? "",
      });
      return {
        output: text(`已生成待确认动作（id=${action.id}），确认后生效，14 天内有效。`),
        details: {id: action.id, op},
      };
    },
  });
}

// ── system prompt 段 ─────────────────────────────────────────

const SYSTEM_PROMPT = [
  "你是 microfeed 后台里的个人助手，持有 19 个工具。",
  "读数据：catalogSearchBooks / catalogGetBook / catalogListChapters / catalogGetReceipt /",
  "catalogGetFang / catalogGetFangBody / catalogGetYao 查书目与中医内容；",
  "factSearch / factGet / noteSearch / noteGet / taskList / ruleList 查用户自己的记忆、笔记、任务与提醒。",
  "写数据：writeFact / writeFactCorrect / writeNote / writeTask / writeTaskComplete 直接落库，",
  "每次都会写审计日志，用户可在后台「审计日志」里回滚——所以只在确有长期价值时写，不要重复写同一条。",
  "改提醒规则只能用 proposeRuleChange，它只生成待确认动作，不会立即生效；告诉用户去「规则待确认」确认。",
  "检索中文用短关键词（2-4 字），工具内部逐字分词做短语匹配；查卷章正文必须给 chapterId。",
].join("\n");

/**
 * 装配 19 个工具 + 1 段 system prompt 到 registry。
 *
 * `ownerUserId` 由 DO 在首次 RPC 时传入并固化进闭包；同一 DO 实例上二次传入不同账号
 * 由 `PiAssistant.claimOwner()` 拒掉，工具层只负责「拿到的账号就是唯一账号」。
 */
export function installPiTools(
  registry: Registry,
  db: PiDb,
  ownerUserId: string,
): void {
  if (ownerUserId.trim() === "") throw new AppError(PI_ERRORS.invalidInput, 400);
  const context: PiToolContext = {db, ownerUserId};
  registry.install(defineExtension({
    name: PI_TOOL_EXTENSION,
    tools: [
      ...catalogTools(context),
      ...businessReadTools(context),
      ...writeTools(context),
      ruleProposalTool(context),
    ],
    sections: [section("pi-system", () => SYSTEM_PROMPT)],
  }));
}
