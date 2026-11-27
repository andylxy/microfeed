import {defineTool} from "@earendil-works/pi-durable";
import {obj, oneOf, opt} from "@earendil-works/pi-schema";
import {PI_TASK_STATUSES, piTaskPriorityFromDb} from "@/shared/Pi";
import type {PiToolContext} from "../shared";
import {all, clampText, LIST_LIMIT, TASK_DESCRIPTION_LIMIT, text} from "../shared";

/** 列出自己的任务（原独立 builder taskListTool，供 businessReadTools 与执行器白名单复用，ADR-0089）。 */
export function taskListTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "taskList",
    description: "列出自己的任务（默认只列未完成，按到期时间升序）。含任务说明，清单型任务的复选框就在说明里。",
    parameters: obj({
      status: opt(oneOf([...PI_TASK_STATUSES, "open"] as const, {
        description: "todo / in_progress / done；open 表示所有未完成，默认 open",
      })),
    }),
    replay: "safe",
    execute: async (args) => {
      const status = args.status ?? "open";
      // d1scan:ignore 走 pi_task_owner (owner_user_id, status, due_at)，等值前缀 + 有序输出。
      // open = 所有未完成（todo+in_progress）；否则按单状态精确过滤。两分支列与排序一致，只 WHERE 与绑定不同。
      const bind = status === "open"
        ? [ownerUserId, LIST_LIMIT]
        : [ownerUserId, status, LIST_LIMIT];
      const rows = await all(db,
        "SELECT id, title, description, status, priority, due_at, project_key FROM pi_task " +
          (status === "open"
            ? "WHERE owner_user_id = ? AND status IN ('todo', 'in_progress') "
            : "WHERE owner_user_id = ? AND status = ? ") +
          "ORDER BY due_at, priority DESC LIMIT ?",
        bind);
      // description 必须带出来：清单型任务（- [ ] / - [x]）的勾选状态只在说明里，
      // 不给说明 agent 无法判断还差哪几项，也就无法决定这一轮该拆出什么后续任务。
      // 20 条 × 1200 字上限，避免把一整页长文塞进上下文。
      const entries = rows.map((row) => ({
        ...row,
        description: clampText(typeof row.description === "string" ? row.description : "", TASK_DESCRIPTION_LIMIT),
        priority: piTaskPriorityFromDb(Number(row.priority ?? 0)),
      }));
      return {output: text(JSON.stringify(entries)), details: {count: entries.length}};
    },
  });
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
taskListTool.config = {key: false, url: false, headers: false} as const;
