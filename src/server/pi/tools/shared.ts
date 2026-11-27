/**
 * Pi 工具层共享辅助 + `PiToolContext`（2026-11-25「每工具一文件」拆分抽出）。
 *
 * 本文件是 `tools/` 子目录下所有工具文件的唯一底层依赖：常量、类型、文本与查询辅助、
 * 写工具共用的审计 + 用量尾部都聚在这里。工具文件之间禁止互相 import，只允许指向本文件、
 * `@/shared/*`、npm 包，以及少数 `../` sibling（`../types` / `../store` / `../action-log` /
 * `../pending-actions` / `../errors`）。
 *
 * 三条硬约束（原 tools.ts 文件头，拆分后对所有工具文件同样生效）：
 * 1. **账号隔离靠闭包**——`ownerUserId` 由 DO 在装配时传入并固化，各工具的参数
 *    schema 里**没有** ownerUserId 字段，模型无法通过参数越权读写别的账号。
 * 2. **只查 7 张内容表 + `pi_*` 业务表**，不碰 `items` / `channels` / `ext_category` /
 *    `ext_book_stats` / `ext_book_status`（对照 `check-front-site-decoupling.ts:76-103` 的
 *    禁用表与 `CONTENT_TABLES` 正面清单）。`ming_ci` 属正面清单但 21 个工具清单里没有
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

import type {PiDb, PiDbPreparedStatement} from "../types";
import type {ProviderKeyEnv} from "../key-crypto";
import {prepareUsage} from "../store";
import {prepareActionLog, resolveFlag, snapshotRow} from "../action-log";

export const LIST_LIMIT = 20;
export const BODY_LIMIT = 4000;
/** taskList 里每条任务说明的字数上限：清单型任务的复选框只在说明里，但整页长文不进上下文。 */
export const TASK_DESCRIPTION_LIMIT = 1200;

/** 「旧行已被本调用转为 historical 且指向新行」的守卫：writeFactCorrect 的新行 INSERT 与审计共用同一条件。 */
export const FACT_SUPERSEDED_GUARD_SQL =
  "EXISTS (SELECT 1 FROM pi_fact WHERE owner_user_id = ? AND id = ? AND superseded_by = ?)";

export interface PiToolContext {
  readonly db: PiDb;
  /** 闭包固化的账号 id；不来自模型参数。 */
  readonly ownerUserId: string;
  /**
   * 运行时环境（ADR-0103）：工具 execute 读自定义 header 时按需解密，
   * 解密的 KEK 从 `UPLOAD_SIGNING_KEY` 取。不参与工具参数、不下发给模型。
   */
  readonly env: ProviderKeyEnv;
}

export function text(value: string) {
  return [{type: "text" as const, text: value}];
}

/** 前缀区间上界：U+10FFFF 的 UTF-8 字节大于任何字符，BINARY collation 下就是「以 q 开头的所有串」的上界。 */
export function prefixUpperBound(prefix: string): string {
  return `${prefix}\u{10FFFF}`;
}

export function clampText(value: string | null | undefined, limit = BODY_LIMIT): string {
  if (!value) return "";
  return value.length <= limit ? value : `${value.slice(0, limit)}…（已截断 ${
    value.length - limit
  } 字）`;
}

export async function all(
  db: PiDb,
  sql: string,
  binds: unknown[],
): Promise<Record<string, unknown>[]> {
  const result = await db.prepare(sql).bind(...binds).all();
  return result.results ?? [];
}

/** 6 个自动写工具的共用尾部：审计 + 用量塞进同一 batch。
 *
 *  `guard` 只在本次业务写真正生效时才让这两条写入生效——否则并发第二次调用会留下
 *  「审计说写成功、目标表其实没动」的假记录。 */
export function auditAndUsage(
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
