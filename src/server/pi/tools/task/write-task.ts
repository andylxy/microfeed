import {defineTool} from "@earendil-works/pi-durable";
import {obj, oneOf, opt, str} from "@earendil-works/pi-schema";
import {normalizeDueAt} from "@/shared/PiDueAt";
import {PI_TASK_PRIORITIES, PI_TASK_PRIORITY_VALUE, type PiTaskPriority} from "@/shared/Pi";
import {randomShortUUID} from "@/shared/StringUtils";
import {todayUtcStart} from "@/shared/DateTime";
import type {PiToolContext} from "../shared";
import {auditAndUsage, text} from "../shared";
import {nowIso} from "../../store";

/** 新建一条任务（原独立 builder writeTaskTool，执行器白名单复用，ADR-0089）。 */
export function writeTaskTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "writeTask",
    description: "新建一条任务（自动记审计日志）。",
    parameters: obj({
      title: str({description: "任务标题", minLength: 1, maxLength: 200}),
      description: opt(str({description: "补充说明", maxLength: 5000})),
      dueAt: opt(str({
        description: "截止时间（UTC），形如 2026-12-01 09:00:00 或 2026-12-01（当日 0 点）",
        maxLength: 40,
      })),
      priority: opt(oneOf(PI_TASK_PRIORITIES, {
        description: "优先级：low / medium / high / urgent，默认 low",
      })),
      projectKey: opt(str({description: "所属项目键", maxLength: 64})),
    }),
    execute: async (args) => {
      const id = randomShortUUID();
      const now = nowIso();
      const priority: PiTaskPriority = args.priority ?? "low";
      // 与后台表单 / Zod schema 同一口径（D04）：非规范写法归一成 `YYYY-MM-DD HH:MM:SS`（UTC），
      // 无法解析直接拒，不把 2026/12/01 这种值写进库（摘要与逾期筛选会静默漏掉它）。
      const dueAt = args.dueAt === undefined ? null : normalizeDueAt(args.dueAt);
      if (args.dueAt !== undefined && dueAt === null) {
        throw new Error("dueAt 无法解析，请用 2026-12-01 或 2026-12-01 09:00:00（UTC）");
      }
      // ADR-0094（D1/D4）：AI 工具绕过 Zod schema，新字段在此显式补默认值。
      // start_at 取当天 UTC 零点（与 store.createTask / 迁移 0217 同口径），task_type 普通任务。
      const row = {
        title: args.title,
        description: args.description ?? "",
        status: "todo",
        priority: PI_TASK_PRIORITY_VALUE[priority],
        start_at: todayUtcStart(),
        due_at: dueAt,
        task_type: "normal",
        project_key: args.projectKey ?? "",
        completed_at: null,
      };
      // 纯 INSERT（随机 id）：约束冲突时 D1 直接抛错，不存在 0 行写入的返回路径。
      await db.batch([
        db.prepare(
          "INSERT INTO pi_task (id, owner_user_id, title, description, status, priority, start_at, due_at, task_type, project_key, created_at, updated_at) "
            + "VALUES (?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?)",
        ).bind(
          id, ownerUserId, row.title, row.description, row.priority,
          row.start_at, row.due_at, row.task_type, row.project_key, now, now,
        ),
        ...auditAndUsage(context, now, {
          tool: "writeTask", targetTable: "pi_task", targetId: id, before: null, after: row,
        }),
      ]);
      return {output: text(`已建任务（id=${id}）。`), details: {id}};
    },
  });
}

// 三属性全关：写内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
writeTaskTool.config = {key: false, url: false, headers: false} as const;
