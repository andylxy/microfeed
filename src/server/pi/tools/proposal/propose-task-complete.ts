import {defineTool} from "@earendil-works/pi-durable";
import {obj, oneOf, opt, str} from "@earendil-works/pi-schema";
import {PI_TASK_STATUSES} from "@/shared/Pi";
import {randomShortUUID} from "@/shared/StringUtils";
import {AppError} from "@/shared/errors";
import type {PiToolContext} from "../shared";
import {text} from "../shared";
import {asText, nullableText} from "../../store";
import {proposeTaskComplete as proposeTaskCompleteAction} from "../../pending-actions";
import {PI_ERRORS} from "../../errors";

/**
 * proposeTaskComplete（ADR-0089）：对话里 agent 干完活后「提议」把目标任务标 done，
 * 不直接写库——生成一条待确认动作，人确认才真正标 done。
 *
 * 与 writeTaskComplete（直接落库）的关键区别：本工具走 HITL，人在「规则待确认」点头才生效。
 * 执行器白名单不含本工具：后端执行计划跑完一轮由系统自动标完成（ADR-0091），
 * 不开人工确认工单。
 */
export function proposeTaskCompleteTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "proposeTaskComplete",
    description:
      "提议把一条任务标记完成。不会立即写库：生成一条待确认动作，由人在后台「规则待确认」里确认后才真正标 done（TTL 14 天）。",
    parameters: obj({
      targetId: str({description: "pi_task.id", minLength: 1, maxLength: 11}),
      expectedStatus: opt(oneOf(PI_TASK_STATUSES, {
        description: "提议者看到的目标任务状态（todo / in_progress / done），用于确认时校验防串味",
      })),
      preview: opt(str({description: "给确认人看的一句话说明", maxLength: 2000})),
    }),
    execute: async (args) => {
      // 读目标任务当前状态做指纹：confirm 时比对，防「提议之后任务被人改过」串味。
      const row = await db.prepare(
        "SELECT status, completed_at FROM pi_task WHERE owner_user_id = ? AND id = ?",
      ).bind(ownerUserId, args.targetId).first();
      if (!row) throw new AppError(PI_ERRORS.notFound, 404);
      const status = asText(row.status);
      if (status !== "todo" && status !== "in_progress" && status !== "done") {
        throw new AppError(PI_ERRORS.invalidInput, 400);
      }
      const action = await proposeTaskCompleteAction(db, ownerUserId, randomShortUUID(), {
        targetId: args.targetId,
        expected: {status, completedAt: nullableText(row.completed_at)},
        preview: args.preview ?? "",
      });
      return {
        output: text(`已生成任务完成提议（id=${action.id}），确认后标 done，14 天内有效。`),
        details: {id: action.id, targetId: args.targetId},
      };
    },
  });
}

// 三属性全关：写内部 D1 表（待确认动作），不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
proposeTaskCompleteTool.config = {key: false, url: false, headers: false} as const;
