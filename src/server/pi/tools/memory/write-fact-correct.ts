import {defineTool} from "@earendil-works/pi-durable";
import {obj, opt, str} from "@earendil-works/pi-schema";
import {AppError} from "@/shared/errors";
import {randomShortUUID} from "@/shared/StringUtils";
import type {PiToolContext} from "../shared";
import {auditAndUsage, FACT_SUPERSEDED_GUARD_SQL, text} from "../shared";
import {nowIso} from "../../store";
import {PI_ERRORS} from "../../errors";

/** 纠正一条已有事实：新建 active 并把旧行转为历史（原独立 builder writeFactCorrectTool，ADR-0089）。 */
export function writeFactCorrectTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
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
      // after_json 要与目标行的实际结果一致，否则审计记录读起来与库内状态不符。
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
}

// 三属性全关：写内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
writeFactCorrectTool.config = {key: false, url: false, headers: false} as const;
