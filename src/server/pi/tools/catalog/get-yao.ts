import {defineTool} from "@earendil-works/pi-durable";
import {obj, str} from "@earendil-works/pi-schema";
import type {PiToolContext} from "../shared";
import {all, LIST_LIMIT, prefixUpperBound, text} from "../shared";

/** 按中药名前缀检索中药条目（原 catalogTools 内的 getYao）。 */
export function catalogGetYaoTool(context: PiToolContext) {
  const {db} = context;
  return defineTool({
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
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
catalogGetYaoTool.config = {key: false, url: false, headers: false} as const;
