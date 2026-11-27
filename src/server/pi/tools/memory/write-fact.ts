import {defineTool} from "@earendil-works/pi-durable";
import {obj, opt, str} from "@earendil-works/pi-schema";
import {randomShortUUID} from "@/shared/StringUtils";
import type {PiToolContext} from "../shared";
import {auditAndUsage, text} from "../shared";
import {nowIso} from "../../store";

/** 把一条值得长期记住的事实写进记忆（原独立 builder writeFactTool，ADR-0089）。 */
export function writeFactTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "writeFact",
    description: "把一条值得长期记住的事实写进记忆（每次写入都会记审计日志）。",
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
}

// 三属性全关：写内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
writeFactTool.config = {key: false, url: false, headers: false} as const;
