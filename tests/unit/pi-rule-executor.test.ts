/**
 * Pi 规则执行器全链路（ADR-0089，T09；收口规则见 ADR-0091；批次模式见 ADR-0093）。
 *
 * 覆盖工单的四条断言，按项目红线**只写不跑**（门禁由 `.microfeed-gate-subset` 手动触发）：
 * 1. 触发分支：目标任务已 done → G1-a 闸门 skip、不写 run、游标照推；未完成 → 跑 runner
 *    并写 ok run，本轮结束即自动标 done（ADR-0091 跑完即完成，无判据、无安全闸）。
 * 2. 批次模式（ADR-0093，claim 不指定任务）：无到期任务 → skip；有到期任务 → 按
 *    优先级 urgent>high>medium>low 逐条跑并标 done，平级按 due_at 升序；单条失败不中断
 *    整轮、失败原因记进 run.result；超过单轮上限 5 条只处理优先级最高的 5 条。
 * 3. 待确认动作双类型路由：`proposeRuleChange` 写 pi_rule、`proposeTaskComplete` 标 pi_task
 *    done，payload 指纹（expected.status/completedAt）被改过则 409。任务完成提议保留给对话，
 *    执行器不再产生它。
 * 4. ext 列映射：执行器规则 ext1（关联任务）与任务 ext1（来源）落库读回一致；
 *    ext2 判据 / 自动完成开关已随 ADR-0091 退役，建规则不再写它。
 */

import {describe, expect, it, vi} from "vitest";

import {
  confirmPendingAction,
  proposeRuleChange,
  proposeTaskComplete,
} from "@/server/pi/pending-actions";
import {createRule, createTask, getRule, getTask, listDueTasksForExecutor, listRuleRuns} from "@/server/pi/store";
import {fireRule} from "@/server/pi/scheduling";
import {PI_TASK_COMPLETE_TOOL} from "@/shared/Pi";
import type {PiRule, PiTask} from "@/shared/Pi";
import {expectPiError} from "./support/pi-errors";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";
/** 北京时间 2026-11-17 10:00:00 对应的 UTC 时刻。 */
const NOW = new Date("2026-11-17T02:00:00.000Z");

let sequence = 0;
function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}${String(sequence).padStart(10, "0")}`;
}

/** 建一条 executor 规则，认领目标任务 taskId（缺省不认领）。 */
async function seedExecutorRule(
  db: PiSqliteDb,
  taskId: string | null,
  spec = "every:60",
): Promise<{ruleId: string}> {
  const ruleId = nextId("r");
  await createRule(db, OWNER, ruleId, {
    name: "执行器规则",
    kind: "executor",
    message: "把它做完",
    scheduleSpec: spec,
    timezone: "Asia/Shanghai",
    enabled: true,
    nextRunAt: toIsoText(NOW),
    linkedTaskId: taskId,
  });
  return {ruleId};
}

/** 建一条目标任务。 */
async function seedTask(
  db: PiSqliteDb,
  status: "todo" | "in_progress" | "done" = "todo",
): Promise<string> {
  const id = nextId("t");
  // ADR-0094（D4/R5）：claim 守卫要求绑定任务是 ai_agent，否则被拒。
  await createTask(db, OWNER, id, {title: "目标任务", taskType: "ai_agent"});
  if (status !== "todo") {
    db.database.prepare("UPDATE pi_task SET status = ? WHERE id = ?").run(status, id);
  }
  return id;
}

/** 建一条带优先级与到期时间的任务（批次模式用，ADR-0093）。
 *  dueAt 用 T19 文本（对齐 ADR-0088）；缺省给一个已到期时刻（NOW 之前）。 */
async function seedDueTask(
  db: PiSqliteDb,
  title: string,
  priority: "low" | "medium" | "high" | "urgent",
  dueAt = "2026-11-17 01:00:00",
): Promise<string> {
  const id = nextId("t");
  // ADR-0094：批次只捞 ai_agent 且 description 非空的任务，测试数据要满足新过滤条件。
  await createTask(db, OWNER, id, {title, priority, dueAt, taskType: "ai_agent", description: "执行指令"});
  return id;
}

function toIsoText(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

/** 执行器 runner：只干活（改任务内容），不碰完成状态；返回 agent 摘要。 */
const workRunner = async (
  _rule: PiRule,
  _ownerUserId: string,
  task: PiTask,
): Promise<string> => `已处理任务 ${task.id}`;

describe("fireRule executor 触发分支（G1-a 闸门）", () => {
  it("目标任务已 done → skip：不跑 runner、不写 run，游标照推", async () => {
    const db = emptyPiDatabase();
    const taskId = await seedTask(db, "done");
    const {ruleId} = await seedExecutorRule(db, taskId);
    let ran = false;
    const runner = async (): Promise<string> => {
      ran = true;
      return "不该被调用";
    };

    const result = await fireRule(db, (await getRule(db, OWNER, ruleId))!, OWNER, NOW, nextId("run"), undefined, runner);

    expect(result.status).toBe("skipped");
    expect(ran).toBe(false);
    // 不写执行记录：G1-a 在 startRun 之前短路。
    expect(await listRuleRuns(db, OWNER, ruleId)).toHaveLength(0);
    // 游标照推（every:60 → 下一分钟），保持心跳。
    const rule = await getRule(db, OWNER, ruleId);
    expect(rule?.nextRunAt).not.toBeNull();
    expect(rule?.nextRunAt).not.toBe(toIsoText(NOW));
  });

  it("目标任务未完成 → 跑 runner 干活、写 ok run，本轮结束即标 done", async () => {
    const db = emptyPiDatabase();
    const taskId = await seedTask(db, "todo");
    const {ruleId} = await seedExecutorRule(db, taskId);

    const result = await fireRule(db, (await getRule(db, OWNER, ruleId))!, OWNER, NOW, nextId("run"), undefined, workRunner);

    expect(result.status).toBe("ok");
    const runs = await listRuleRuns(db, OWNER, ruleId);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.result).toContain("已处理任务");
    // ADR-0091 跑完即完成：本轮跑成功就闭环，无需判据、无需任何开关。
    expect((await getTask(db, OWNER, taskId))?.status).toBe("done");
  });

  it("执行器不生成待确认提议（白名单没有提议工具）", async () => {
    const db = emptyPiDatabase();
    const taskId = await seedTask(db, "in_progress");
    const {ruleId} = await seedExecutorRule(db, taskId);

    const result = await fireRule(db, (await getRule(db, OWNER, ruleId))!, OWNER, NOW, nextId("run"), undefined, workRunner);

    expect(result.status).toBe("ok");
    // 执行器白名单没有提议工具：后端执行计划不开人工确认工单。
    const pending = db.database.prepare(
      "SELECT tool FROM pi_pending_action WHERE owner_user_id = ?",
    ).all() as unknown as {tool: string}[];
    expect(pending).toHaveLength(0);
  });
});

describe("fireRule executor 批次模式（claim 不指定任务，ADR-0093）", () => {
  it("无到期任务 → skip：不跑 runner、不写 run，游标照推", async () => {
    const db = emptyPiDatabase();
    // 建一条未到期的任务（due 在 NOW 之后）：不该被捞进批次。
    await seedDueTask(db, "还没到时间", "urgent", "2026-11-17 03:00:00");
    const {ruleId} = await seedExecutorRule(db, null);
    let ran = false;
    const runner = async (): Promise<string> => {
      ran = true;
      return "不该被调用";
    };

    const result = await fireRule(db, (await getRule(db, OWNER, ruleId))!, OWNER, NOW, nextId("run"), undefined, runner);

    expect(result.status).toBe("skipped");
    expect(ran).toBe(false);
    expect(await listRuleRuns(db, OWNER, ruleId)).toHaveLength(0);
  });

  it("有到期任务 → 按优先级 urgent>high>medium>low 逐条跑并标 done", async () => {
    const db = emptyPiDatabase();
    // 故意按低→紧急的插入顺序，验证排序是按优先级而非插入序。
    const low = await seedDueTask(db, "低优先级", "low");
    const urgent = await seedDueTask(db, "紧急任务", "urgent");
    const medium = await seedDueTask(db, "中优先级", "medium");
    const high = await seedDueTask(db, "高优先级", "high");
    const {ruleId} = await seedExecutorRule(db, null);

    const visited: string[] = [];
    const orderRunner = async (
      _rule: PiRule,
      _ownerUserId: string,
      task: PiTask,
    ): Promise<string> => {
      visited.push(task.id);
      return `处理了 ${task.id}`;
    };

    const result = await fireRule(db, (await getRule(db, OWNER, ruleId))!, OWNER, NOW, nextId("run"), undefined, orderRunner);

    expect(result.status).toBe("ok");
    // 优先级从高到低：urgent → high → medium → low。
    expect(visited).toEqual([urgent, high, medium, low]);
    // 逐条标完成。
    for (const id of [urgent, high, medium, low]) {
      expect((await getTask(db, OWNER, id))?.status).toBe("done");
    }
    // 结果汇总写进 run.result。
    const runs = await listRuleRuns(db, OWNER, ruleId);
    expect(runs[0]?.result).toContain("完成 4 条");
  });

  it("单条任务 runner 抛异常 → 不中断整轮，其余照常标 done，失败原因记进结果", async () => {
    const db = emptyPiDatabase();
    const ok = await seedDueTask(db, "能成功", "high");
    const bad = await seedDueTask(db, "会失败", "urgent");
    const {ruleId} = await seedExecutorRule(db, null);

    const runner = async (
      _rule: PiRule,
      _ownerUserId: string,
      task: PiTask,
    ): Promise<string> => {
      if (task.id === bad) throw new Error("这条任务炸了");
      return "干完了";
    };

    const result = await fireRule(db, (await getRule(db, OWNER, ruleId))!, OWNER, NOW, nextId("run"), undefined, runner);

    // 整轮不因单条失败而 failed。
    expect(result.status).toBe("ok");
    // 成功的那条照常标 done；失败的那条保持原状态（下一轮重试）。
    expect((await getTask(db, OWNER, ok))?.status).toBe("done");
    expect((await getTask(db, OWNER, bad))?.status).not.toBe("done");
    const runs = await listRuleRuns(db, OWNER, ruleId);
    expect(runs[0]?.result).toContain("完成 1 条");
    expect(runs[0]?.result).toContain("失败 1 条");
    expect(runs[0]?.result).toContain("这条任务炸了");
  });

  it("到期任务超过单轮上限 5 条 → 只处理优先级最高的 5 条，其余下一轮再捞", async () => {
    const db = emptyPiDatabase();
    const visited: string[] = [];
    const ids: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      // 全部同优先级 low，靠 due_at 升序决定先后：先到期的先做。
      // due 全部落在 NOW(11-17 02:00) 之前的前一天，保证 7 条全部到期、只被上限 5 截断。
      ids.push(await seedDueTask(db, `任务${i}`, "low", `2026-11-16 0${i}:00:00`));
    }
    const {ruleId} = await seedExecutorRule(db, null);

    const runner = async (
      _rule: PiRule,
      _ownerUserId: string,
      task: PiTask,
    ): Promise<string> => {
      visited.push(task.id);
      return "ok";
    };

    const result = await fireRule(db, (await getRule(db, OWNER, ruleId))!, OWNER, NOW, nextId("run"), undefined, runner);

    expect(result.status).toBe("ok");
    // 单轮上限 5 条（PI_EXECUTOR_BATCH_MAX），只处理前 5 条（due_at 升序）。
    expect(visited).toHaveLength(5);
    expect(visited).toEqual(ids.slice(0, 5));
    // 被处理的前 5 条标 done；剩下 2 条保持 todo，下一轮再捞。
    for (const id of ids.slice(0, 5)) {
      expect((await getTask(db, OWNER, id))?.status).toBe("done");
    }
    for (const id of ids.slice(5)) {
      expect((await getTask(db, OWNER, id))?.status).toBe("todo");
    }
  });
});

describe("待确认动作双类型路由（confirm 按 tool 路由）", () => {
  it("任务完成提议确认 → 任务标 done + 审计 + 用量", async () => {
    const db = emptyPiDatabase();
    const taskId = await seedTask(db, "todo");
    await proposeTaskComplete(db, OWNER, "p1", {
      targetId: taskId,
      expected: {status: "todo", completedAt: null},
    });

    const result = await confirmPendingAction(db, OWNER, "p1");

    expect(result.replayed).toBe(false);
    const task = await getTask(db, OWNER, taskId);
    expect(task?.status).toBe("done");
    expect(task?.completedAt).not.toBeNull();
    expect(db.database.prepare(
      "SELECT COUNT(*) AS n FROM pi_action_log WHERE tool = ?",
    ).get(PI_TASK_COMPLETE_TOOL)).toEqual({n: 1});
  });

  it("提议之后任务被改过 → 409 pendingActionVersion，不标 done", async () => {
    const db = emptyPiDatabase();
    const taskId = await seedTask(db, "todo");
    await proposeTaskComplete(db, OWNER, "p1", {
      targetId: taskId,
      expected: {status: "todo", completedAt: null},
    });
    // 模拟提议后任务被人改成 in_progress（指纹对不上）。
    db.database.prepare("UPDATE pi_task SET status = 'in_progress' WHERE id = ?").run(taskId);

    await expectPiError(
      () => confirmPendingAction(db, OWNER, "p1"),
      "errors.pi.pendingActionVersion",
      409,
    );
    expect((await getTask(db, OWNER, taskId))?.status).toBe("in_progress");
  });

  it("规则提议仍走写规则（既有行为不回归）", async () => {
    const db = emptyPiDatabase();
    const {ruleId} = await seedExecutorRule(db, null);
    const rule = (await getRule(db, OWNER, ruleId))!;
    await proposeRuleChange(db, OWNER, "p2", {
      tool: "proposeRuleChange",
      targetId: ruleId,
      proposal: {
        op: "update",
        fields: {
          name: "改名后", kind: rule.kind, message: rule.message,
          scheduleSpec: rule.scheduleSpec, timezone: rule.timezone, enabled: rule.enabled,
        },
        expected: {
          name: rule.name, kind: rule.kind, message: rule.message,
          scheduleSpec: rule.scheduleSpec, timezone: rule.timezone, enabled: rule.enabled,
          updatedAt: rule.updatedAt,
        },
      },
    });

    await confirmPendingAction(db, OWNER, "p2");
    expect((await getRule(db, OWNER, ruleId))?.name).toBe("改名后");
  });
});

describe("ext 列映射（执行器规则与任务来源）", () => {
  it("执行器规则 ext1 落库读回一致；ext2 判据已退役不再写", async () => {
    const db = emptyPiDatabase();
    const taskId = await seedTask(db, "todo");
    const {ruleId} = await seedExecutorRule(db, taskId);

    const rule = await getRule(db, OWNER, ruleId);
    expect(rule?.kind).toBe("executor");
    expect(rule?.linkedTaskId).toBe(taskId);
    // ext 列真实落库：ext1 = {"taskId":...}；ext2 判据随 ADR-0091 退役，建规则不写该列（NULL）。
    const row = db.database.prepare(
      "SELECT ext1, ext2 FROM pi_rule WHERE id = ?",
    ).get(ruleId) as {ext1: string; ext2: string};
    expect(JSON.parse(row.ext1)).toEqual({taskId});
    expect(row.ext2).toBeNull();
  });

  it("非执行器规则 linkedTaskId 为 null（互不污染）", async () => {
    const db = emptyPiDatabase();
    await createRule(db, OWNER, "r-reminder", {
      name: "普通提醒", kind: "reminder", scheduleSpec: "daily:09:00",
    });
    const rule = await getRule(db, OWNER, "r-reminder");
    expect(rule?.linkedTaskId).toBeNull();
  });

  it("任务 ext1 落库读回一致（来源规则）", async () => {
    const db = emptyPiDatabase();
    const id = nextId("t");
    await createTask(db, OWNER, id, {title: "带来源", sourceRuleId: "r9"});

    const task = await getTask(db, OWNER, id);
    expect(task?.sourceRuleId).toBe("r9");
    const row = db.database.prepare(
      "SELECT ext1 FROM pi_task WHERE id = ?",
    ).get(id) as {ext1: string};
    expect(row.ext1).toBe("r9");
  });

  it("人手建任务缺省无来源", async () => {
    const db = emptyPiDatabase();
    const id = nextId("t");
    await createTask(db, OWNER, id, {title: "手建"});

    const task = await getTask(db, OWNER, id);
    expect(task?.sourceRuleId).toBeNull();
  });
});

describe("ADR-0094 任务分类与任务内容过滤", () => {
  const DUE = "2026-11-17 01:00:00";

  it("批次只捞 ai_agent 且 description 非空的任务（R1/R4）", async () => {
    const db = emptyPiDatabase();
    const agent = await seedDueTask(db, "AI 任务", "high", DUE);
    const normalId = nextId("t");
    await createTask(db, OWNER, normalId, {title: "普通任务", dueAt: DUE, taskType: "normal", description: "指令"});
    const emptyId = nextId("t");
    await createTask(db, OWNER, emptyId, {title: "空内容", dueAt: DUE, taskType: "ai_agent", description: ""});

    const due = await listDueTasksForExecutor(db, OWNER, toIsoText(NOW), 5);
    expect(due.map((task) => task.id)).toEqual([agent]);
  });

  it("claim 绑定普通任务 → 记 failed 并跳过，不跑 runner、不标完成（R5）", async () => {
    const db = emptyPiDatabase();
    const normalId = nextId("t");
    await createTask(db, OWNER, normalId, {title: "普通任务", taskType: "normal", description: "指令"});
    const ruleId = nextId("r");
    await createRule(db, OWNER, ruleId, {
      name: "误绑普通任务",
      kind: "executor",
      scheduleSpec: "every:60",
      timezone: "Asia/Shanghai",
      enabled: true,
      nextRunAt: toIsoText(NOW),
      linkedTaskId: normalId,
    });

    const runner = vi.fn(async (): Promise<string> => "不该被调用");
    const result = await fireRule(db, (await getRule(db, OWNER, ruleId))!, OWNER, NOW, nextId("run"), undefined, runner);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("not an AI Agent task");
    expect(runner).not.toHaveBeenCalled();
    expect((await getTask(db, OWNER, normalId))?.status).toBe("todo");
  });

  it("未知 task_type 值回落 normal（R3）", async () => {
    const db = emptyPiDatabase();
    const id = nextId("t");
    await createTask(db, OWNER, id, {title: "脏数据", taskType: "ai_agent"});
    db.database.prepare("UPDATE pi_task SET task_type = ? WHERE id = ?").run("unknown", id);

    const task = await getTask(db, OWNER, id);
    expect(task?.taskType).toBe("normal");
  });
});
