import {defineTool} from "@earendil-works/pi-durable";
import {obj, opt, str} from "@earendil-works/pi-schema";
import {AppError} from "@/shared/errors";
import type {PiToolContext} from "../shared";
import {all, LIST_LIMIT, prefixUpperBound, text} from "../shared";
import {PI_ERRORS} from "../../errors";

/** 按方名前缀或来源书名检索方剂（原 catalogTools 内的 getFang）。 */
export function catalogGetFangTool(context: PiToolContext) {
  const {db} = context;
  return defineTool({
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
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
catalogGetFangTool.config = {key: false, url: false, headers: false} as const;
