import {defineTool} from "@earendil-works/pi-durable";
import {obj, str} from "@earendil-works/pi-schema";
import type {PiToolContext} from "../shared";
import {clampText, text} from "../shared";

/** 按 id 取一篇笔记的正文（原独立 builder noteGetTool，ADR-0089）。 */
export function noteGetTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "noteGet",
    description: "按 id 取一篇笔记的正文。",
    parameters: obj({id: str({description: "pi_note.id", minLength: 1, maxLength: 11})}),
    replay: "safe",
    execute: async (args) => {
      // d1scan:ignore 主键 (owner_user_id, id) 点查，单行。
      const row = await db.prepare(
        "SELECT id, title, content, project_key, updated_at FROM pi_note " +
          "WHERE owner_user_id = ? AND id = ?",
      ).bind(ownerUserId, args.id).first();
      return {
        output: text(row ? JSON.stringify({...row, content: clampText(row.content as string)}) : "未找到该笔记。"),
        details: {found: row !== null},
      };
    },
  });
}
