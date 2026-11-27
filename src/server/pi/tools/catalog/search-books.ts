import {defineTool} from "@earendil-works/pi-durable";
import {obj, str} from "@earendil-works/pi-schema";
import type {PiToolContext} from "../shared";
import {all, LIST_LIMIT, text} from "../shared";

/** 按书名或作者关键词检索书目（原 catalogTools 内的 searchBooks，2026-11-25 拆分为独立文件）。 */
export function catalogSearchBooksTool(context: PiToolContext) {
  const {db} = context;
  return defineTool({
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
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
catalogSearchBooksTool.config = {key: false, url: false, headers: false} as const;
