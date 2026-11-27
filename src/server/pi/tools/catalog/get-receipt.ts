import {defineTool} from "@earendil-works/pi-durable";
import {int, obj, opt, str} from "@earendil-works/pi-schema";
import type {PiToolContext} from "../shared";
import {all, clampText, text} from "../shared";

/** 取某卷章的正文条目（原 catalogTools 内的 getReceipt）。 */
export function catalogGetReceiptTool(context: PiToolContext) {
  const {db} = context;
  return defineTool({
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
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
catalogGetReceiptTool.config = {key: false, url: false, headers: false} as const;
