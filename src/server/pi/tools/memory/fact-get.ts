import {defineTool} from "@earendil-works/pi-durable";
import {obj, str} from "@earendil-works/pi-schema";
import type {PiToolContext} from "../shared";
import {text} from "../shared";

/** 按 id 取一条记忆事实的完整内容与状态（原独立 builder factGetTool，ADR-0089）。 */
export function factGetTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "factGet",
    description: "按 id 取一条记忆事实的完整内容与状态。",
    parameters: obj({id: str({description: "pi_fact.id", minLength: 1, maxLength: 11})}),
    replay: "safe",
    execute: async (args) => {
      // d1scan:ignore 主键 (owner_user_id, id) 点查，单行。
      const row = await db.prepare(
        "SELECT * FROM pi_fact WHERE owner_user_id = ? AND id = ?",
      ).bind(ownerUserId, args.id).first();
      return {
        output: text(row ? JSON.stringify(row) : "未找到该事实。"),
        details: {found: row !== null},
      };
    },
  });
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
factGetTool.config = {key: false, url: false, headers: false} as const;
