import {defineTool} from "@earendil-works/pi-durable";
import {obj, str} from "@earendil-works/pi-schema";
import {toFtsPhrase} from "@/shared/ItemSearchSql";
import type {PiToolContext} from "../shared";
import {all, text} from "../shared";

/** 在自己的长期记忆里检索事实（原独立 builder factSearchTool，ADR-0089）。 */
export function factSearchTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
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
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
factSearchTool.config = {key: false, url: false, headers: false} as const;
