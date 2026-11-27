import {defineTool} from "@earendil-works/pi-durable";
import {obj, opt, str} from "@earendil-works/pi-schema";
import {randomShortUUID} from "@/shared/StringUtils";
import type {PiToolContext} from "../shared";
import {auditAndUsage, text} from "../shared";
import {nowIso} from "../../store";

/** 新建一篇笔记（原独立 builder writeNoteTool，ADR-0089）。 */
export function writeNoteTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "writeNote",
    description: "新建一篇笔记（自动记审计日志）。",
    parameters: obj({
      title: str({description: "标题", minLength: 1, maxLength: 200}),
      content: opt(str({description: "正文", maxLength: 100_000})),
      projectKey: opt(str({description: "所属项目键", maxLength: 64})),
    }),
    execute: async (args) => {
      const id = randomShortUUID();
      const now = nowIso();
      const row = {
        title: args.title,
        content: args.content ?? "",
        project_key: args.projectKey ?? "",
        update_note: "",
      };
      // 纯 INSERT（随机 id）：约束冲突时 D1 直接抛错，不存在 0 行写入的返回路径。
      await db.batch([
        db.prepare(
          "INSERT INTO pi_note (id, owner_user_id, title, content, project_key, update_note, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, '', ?, ?)",
        ).bind(id, ownerUserId, row.title, row.content, row.project_key, now, now),
        ...auditAndUsage(context, now, {
          tool: "writeNote", targetTable: "pi_note", targetId: id, before: null, after: row,
        }),
      ]);
      return {output: text(`已建笔记（id=${id}）。`), details: {id}};
    },
  });
}

// 三属性全关：写内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
writeNoteTool.config = {key: false, url: false, headers: false} as const;
