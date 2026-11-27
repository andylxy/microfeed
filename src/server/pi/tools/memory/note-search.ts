import {defineTool} from "@earendil-works/pi-durable";
import {obj, str} from "@earendil-works/pi-schema";
import {toFtsPhrase} from "@/shared/ItemSearchSql";
import type {PiToolContext} from "../shared";
import {all, text} from "../shared";

/** 在自己的笔记里检索（原独立 builder noteSearchTool，ADR-0089）。 */
export function noteSearchTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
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
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
noteSearchTool.config = {key: false, url: false, headers: false} as const;
