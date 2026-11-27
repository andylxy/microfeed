import {defineTool} from "@earendil-works/pi-durable";
import {obj, str} from "@earendil-works/pi-schema";
import type {PiToolContext} from "../shared";
import {all, text} from "../shared";

/** 取一个方剂的组成（原 catalogTools 内的 getFangBody）。 */
export function catalogGetFangBodyTool(context: PiToolContext) {
  const {db} = context;
  return defineTool({
    name: "catalogGetFangBody",
    description: "取一个方剂的组成（药名、用量、炮制，按 position 升序）。",
    parameters: obj({
      fangId: str({description: "fang_yao.id", minLength: 1, maxLength: 11}),
    }),
    replay: "safe",
    execute: async (args) => {
      // d1scan:ignore 走 fang_yao_body_position (fang_yao_id, position)，有序输出。
      const rows = await all(db,
        "SELECT position, show_name, amount, extra_process, weight FROM fang_yao_body " +
          "WHERE fang_yao_id = ? ORDER BY position LIMIT 100",
        [args.fangId]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
catalogGetFangBodyTool.config = {key: false, url: false, headers: false} as const;
