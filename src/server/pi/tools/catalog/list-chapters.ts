import {defineTool} from "@earendil-works/pi-durable";
import {obj, str} from "@earendil-works/pi-schema";
import type {PiToolContext} from "../shared";
import {all, text} from "../shared";

/** 列出一本书的卷章标题（原 catalogTools 内的 listChapters）。 */
export function catalogListChaptersTool(context: PiToolContext) {
  const {db} = context;
  return defineTool({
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
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
catalogListChaptersTool.config = {key: false, url: false, headers: false} as const;
