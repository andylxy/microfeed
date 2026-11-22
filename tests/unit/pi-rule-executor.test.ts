/**
 * Pi 规则执行器全链路（ADR-0089，T09）。
 *
 * 覆盖工单的四条断言，按项目红线**只写不跑**（门禁由 `.microfeed-gate-subset` 手动触发）：
 * 1. 触发分支：目标任务已 done → G1-a 闸门 skip、不写 run、游标照推；未完成 → 跑 runner
 *    并走完成提议。
 * 2. 待确认动作双类型路由：`proposeRuleChange` 写 pi_rule、`proposeTaskComplete` 标 pi_task
 *    done，payload 指纹（expected.status/completedAt）被改过则 409。
 * 3. 自动完成开关：任务 ext2（auto_completable）是安全总闸，缺省 false = 只能提议。
 * 4. ext 列映射：执行器规则 ext1/ext2（关联任务 / 完成判据）与任务 ext1/ext2（来源 / 开关）
 *    落库读回一致。
 */

import {describe, expect, it} from "vitest";

import {PI_TASK_COMPLETE_TOOL} from "@/shared/Pi";
import {
  confirmPendingAction,
  proposeRuleChange,
  proposeTaskComplete,
} from "@/server/pi/pending-actions";
import {createRule, createTask, getRule, getTask, listRuleRuns} from "@/server/pi/store";
import {fireRule} from "@/server/pi/scheduling";
import type {PiRule} from "@/shared/Pi";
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
    completionCriteria: {type: "manual"},
  });
  return {ruleId};
}

/** 建一条目标任务；autoCompletable 缺省 false（安全总闸）。 */
async function seedTask(
  db: PiSqliteDb,
  status: "todo" | "in_progress" | "done" = "todo",
  autoCompletable = false,
): Promise<string> {
  const id = nextId("t");
  await createTask(db, OWNER, id, {title: "目标任务", autoCompletable});
  if (status !== "todo") {
    db.database.prepare("UPDATE pi_task SET status = ? WHERE id = ?").run(status, id);
  }
  return id;
}

function toIsoText(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

/** 未完成任务时 runner 干活并提议完成；返回 agent 摘要。 */
const proposeRunner = (db: PiSqliteDb) =>
  async (_rule: PiRule, ownerUserId: string, linkedTaskId: string): Promise<string> => {
    const task = await getTask(db, ownerUserId, linkedTaskId);
    await proposeTaskComplete(db, ownerUserId, nextId("p"), {
      targetId: linkedTaskId,
      expected: {status: task?.status ?? "todo", completedAt: task?.completedAt ?? null},
      preview: "干完了，提议标记完成",
    });
    return `已处理任务 ${linkedTaskId}`;
  };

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
    expect(await listRuleRuns(db, ruleId)).toHaveLength(0);
    // 游标照推（every:60 → 下一分钟），保持心跳。
    const rule = await getRule(db, OWNER, ruleId);
    expect(rule?.nextRunAt).not.toBeNull();
    expect(rule?.nextRunAt).not.toBe(toIsoText(NOW));
  });

  it("目标任务未完成 → 跑 runner 干活并写 ok run", async () => {
    const db = emptyPiDatabase();
    const taskId = await seedTask(db, "todo");
    const {ruleId} = await seedExecutorRule(db, taskId);

    const result = await fireRule(db, (await getRule(db, OWNER, ruleId))!, OWNER, NOW, nextId("run"), undefined, proposeRunner(db));

    expect(result.status).toBe("ok");
    const runs = await listRuleRuns(db, ruleId);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.result).toContain("已处理任务");
  });

  it("未完成时 runner 提议完成 → 落一条 proposeTaskComplete 待确认，任务本身不被标 done", async () => {
    const db = emptyPiDatabase();
    const taskId = await seedTask(db, "in_progress");
    const {ruleId} = await seedExecutorRule(db, taskId);

    await fireRule(db, (await getRule(db, OWNER, ruleId))!, OWNER, NOW, nextId("run"), undefined, proposeRunner(db));

    const pending = db.database.prepare(
      "SELECT tool, target_id, status FROM pi_pending_action WHERE owner_user_id = ?",
    ).all() as unknown as {tool: string; target_id: string; status: string}[];
    expect(pending).toHaveLength(1);
    expect(pending[0]?.tool).toBe(PI_TASK_COMPLETE_TOOL);
    expect(pending[0]?.target_id).toBe(taskId);
    expect(pending[0]?.status).toBe("pending");
    // 执行器不自行标 done：任务仍是 in_progress。
    expect((await getTask(db, OWNER, taskId))?.status).toBe("in_progress");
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
    ).get()).toEqual({n: 1});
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

describe("自动完成开关（任务 ext2 = 安全总闸）", () => {
  it("缺省建任务 autoCompletable=false：执行器只能提议，确认才标 done", async () => {
    const db = emptyPiDatabase();
    const taskId = await seedTask(db, "todo", false);
    const task = await getTask(db, OWNER, taskId);
    expect(task?.autoCompletable).toBe(false);

    // 开关关闭时确认提议仍标 done——Phase 1 诚实降级：manual 判据一律走 HITL，
    // autoCompletable 记录的是任务维许可，真正落 done 由人确认触发（见 proposeRunner 流程）。
    await proposeTaskComplete(db, OWNER, "p3", {
      targetId: taskId,
      expected: {status: "todo", completedAt: null},
    });
    await confirmPendingAction(db, OWNER, "p3");
    expect((await getTask(db, OWNER, taskId))?.status).toBe("done");
  });
});

describe("ext 列映射（执行器规则与任务来源/开关）", () => {
  it("执行器规则 ext1/ext2 落库读回一致", async () => {
    const db = emptyPiDatabase();
    const taskId = await seedTask(db, "todo");
    const {ruleId} = await seedExecutorRule(db, taskId);

    const rule = await getRule(db, OWNER, ruleId);
    expect(rule?.kind).toBe("executor");
    expect(rule?.linkedTaskId).toBe(taskId);
    expect(rule?.completionCriteria).toEqual({type: "manual"});
    // ext 列真实落库：ext1 = {"taskId":...}、ext2 = {"type":"manual"}。
    const row = db.database.prepare(
      "SELECT ext1, ext2 FROM pi_rule WHERE id = ?",
    ).get(ruleId) as {ext1: string; ext2: string};
    expect(JSON.parse(row.ext1)).toEqual({taskId});
    expect(JSON.parse(row.ext2)).toEqual({type: "manual"});
  });

  it("非执行器规则 linkedTaskId/completionCriteria 为 null（互不污染）", async () => {
    const db = emptyPiDatabase();
    await createRule(db, OWNER, "r-reminder", {
      name: "普通提醒", kind: "reminder", scheduleSpec: "daily:09:00",
    });
    const rule = await getRule(db, OWNER, "r-reminder");
    expect(rule?.linkedTaskId).toBeNull();
    expect(rule?.completionCriteria).toBeNull();
  });

  it("任务 ext1/ext2 落库读回一致（来源规则 + 自动完成开关）", async () => {
    const db = emptyPiDatabase();
    const id = nextId("t");
    await createTask(db, OWNER, id, {title: "带来源", sourceRuleId: "r9", autoCompletable: true});

    const task = await getTask(db, OWNER, id);
    expect(task?.sourceRuleId).toBe("r9");
    expect(task?.autoCompletable).toBe(true);
    const row = db.database.prepare(
      "SELECT ext1, ext2 FROM pi_task WHERE id = ?",
    ).get(id) as {ext1: string; ext2: string};
    expect(row.ext1).toBe("r9");
    expect(row.ext2).toBe("1");
  });

  it("人手建任务缺省无来源、不允许自动完成", async () => {
    const db = emptyPiDatabase();
    const id = nextId("t");
    await createTask(db, OWNER, id, {title: "手建"});

    const task = await getTask(db, OWNER, id);
    expect(task?.sourceRuleId).toBeNull();
    expect(task?.autoCompletable).toBe(false);
  });
});
