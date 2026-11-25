import {defineTool} from "@earendil-works/pi-durable";
import {obj, oneOf, opt, str} from "@earendil-works/pi-schema";
import {AppError} from "@/shared/errors";
import {PI_TASK_PRIORITIES, PI_TASK_PRIORITY_VALUE} from "@/shared/Pi";
import type {PiToolContext} from "../shared";
import {auditAndUsage, text} from "../shared";
import {nowIso} from "../../store";
import {PI_ERRORS} from "../../errors";

/**
 * writeTaskUpdate：改一条已存在任务的标题 / 优先级（**只有执行器用它**，ADR-0090 D4）。
 *
 * 为什么需要它：执行器白名单里 `writeTask` 只会**新建**，动不了目标任务本身；执行器至少要能
 * 修订目标的标题与优先级，否则「把任务往前推」只剩下新建一堆新任务。
 *
 * **刻意不开放 `description` 与 `dueAt`**（ADR-0091）：这两列归人维护——清单在任务页勾、
 * 截止由人设。执行器只负责修订标题与优先级，不碰任务的内容与时间口径。
 *
 * 也不给 `status`：标完成走独立的 `writeTaskComplete` 工具，这个工具只修订标题/优先级。
 */
export function writeTaskUpdateTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "writeTaskUpdate",
    description:
      "改一条已存在任务的标题或优先级（自动记审计）。说明里的清单项与截止时间归人维护，" +
      "你没有改它们的工具；也不能改状态：这一轮跑完系统会自动把目标任务标完成。",
    parameters: obj({
      id: str({description: "pi_task.id", minLength: 1, maxLength: 11}),
      title: opt(str({description: "新标题", minLength: 1, maxLength: 200})),
      priority: opt(oneOf(PI_TASK_PRIORITIES, {
        description: "优先级：low / medium / high / urgent",
      })),
    }),
    execute: async (args) => {
      // 两个可写字段都没给就地崩，与同函数 notFound / done 的处置保持一致：返回一句「没有可改
      // 字段」的安慰文本会让模型以为改成功了。
      if (args.title === undefined && args.priority === undefined) {
        throw new AppError(PI_ERRORS.invalidInput, 400);
      }
      const before = await db.prepare(
        "SELECT title, description, status, priority, due_at, project_key, completed_at FROM pi_task " +
          "WHERE owner_user_id = ? AND id = ?",
      ).bind(ownerUserId, args.id).first();
      if (!before) throw new AppError(PI_ERRORS.notFound, 404);
      if (String(before.status) === "done") {
        throw new AppError(PI_ERRORS.invalidInput, 400);
      }
      const now = nowIso();
      const title = args.title ?? String(before.title ?? "");
      const priorityValue = args.priority === undefined
        ? Number(before.priority ?? 0)
        : PI_TASK_PRIORITY_VALUE[args.priority];
      const after = {...before, title, priority: priorityValue};
      await db.batch([
        db.prepare(
          "UPDATE pi_task SET title = ?, priority = ?, updated_at = ? " +
            "WHERE owner_user_id = ? AND id = ? AND status <> 'done'",
        ).bind(title, priorityValue, now, ownerUserId, args.id),
        // 审计只在本次 UPDATE 真的改了行时写（并发下第二次不留假记录）。
        ...auditAndUsage(context, now, {
          tool: "writeTaskUpdate", targetTable: "pi_task", targetId: args.id, before, after,
        }, {
          sql: "EXISTS (SELECT 1 FROM pi_task WHERE owner_user_id = ? AND id = ? AND updated_at = ?)",
          binds: [ownerUserId, args.id, now],
        }),
      ]);
      return {output: text("已更新任务。"), details: {id: args.id}};
    },
  });
}
