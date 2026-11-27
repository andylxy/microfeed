import {defineTool} from "@earendil-works/pi-durable";
import {obj, str} from "@earendil-works/pi-schema";
import type {PiToolContext} from "../shared";
import {text} from "../shared";

/** 按书目 id 取单本书的完整信息（原 catalogTools 内的 getBook）。 */
export function catalogGetBookTool(context: PiToolContext) {
  const {db} = context;
  return defineTool({
    name: "catalogGetBook",
    description: "按书目 id 取单本书的完整信息。",
    parameters: obj({id: str({description: "book_info.id", minLength: 1, maxLength: 11})}),
    replay: "safe",
    execute: async (args) => {
      // d1scan:ignore 主键 id 点查，单行；book_info 本地 12 行。
      const row = await db.prepare(
        "SELECT * FROM book_info WHERE id = ? AND deleted_at IS NULL AND is_enable = 1",
      ).bind(args.id).first();
      return {
        output: text(row ? JSON.stringify(row) : "未找到该书目。"),
        details: {found: row !== null},
      };
    },
  });
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
catalogGetBookTool.config = {key: false, url: false, headers: false} as const;
