import {defineTool} from "@earendil-works/pi-durable";
import {obj, str} from "@earendil-works/pi-schema";
import {AppError} from "@/shared/errors";
import type {PiToolContext} from "../shared";
import {auditAndUsage, text} from "../shared";
import {nowIso} from "../../store";
import {PI_ERRORS} from "../../errors";

/** 把一条任务标记完成（原独立 builder writeTaskCompleteTool，执行器白名单复用，ADR-0089）。 */
export function writeTaskCompleteTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "writeTaskComplete",
    description: "把一条任务标记完成（自动记审计日志；已完成的再调一次不重复写）。",
    parameters: obj({id: str({description: "pi_task.id", minLength: 1, maxLength: 11})}),
    execute: async (args) => {
      const before = await db.prepare(
        "SELECT title, description, status, priority, due_at, project_key, completed_at FROM pi_task " +
          "WHERE owner_user_id = ? AND id = ?",
      ).bind(ownerUserId, args.id).first();
      if (!before) throw new AppError(PI_ERRORS.notFound, 404);
      if (String(before.status) === "done") {
        return {output: text("该任务已经是完成状态。"), details: {id: args.id, changed: false}};
      }
      const now = nowIso();
      const after = {...before, status: "done", completed_at: now};
      const results = await db.batch([
        db.prepare(
          "UPDATE pi_task SET status = 'done', completed_at = ?, updated_at = ? " +
            "WHERE owner_user_id = ? AND id = ? AND completed_at IS NULL",
        ).bind(now, now, ownerUserId, args.id),
        // 审计与用量只在这次 UPDATE 真的改了行时才写：并发第二次调用不能留假记录。
        ...auditAndUsage(context, now, {
          tool: "writeTaskComplete", targetTable: "pi_task", targetId: args.id,
          before, after,
        }, {
          sql: "EXISTS (SELECT 1 FROM pi_task WHERE owner_user_id = ? AND id = ? AND completed_at = ?)",
          binds: [ownerUserId, args.id, now],
        }),
      ]);
      return {
        output: text((results[0]?.meta?.changes ?? 0) > 0 ? "已标记完成。" : "该任务已经是完成状态。"),
        details: {id: args.id, changed: (results[0]?.meta?.changes ?? 0) > 0},
      };
    },
  });
}

// 三属性全关：写内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
writeTaskCompleteTool.config = {key: false, url: false, headers: false} as const;
