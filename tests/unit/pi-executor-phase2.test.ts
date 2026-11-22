/**
 * Pi 执行器 Phase 2（ADR-0090）：确定性判据 DSL + 模板建任务 + 判据成立自动闭环。
 *
 * 覆盖工单断言，按项目红线**只写不跑**（门禁由 `.microfeed-gate-subset` 手动触发）：
 * 1. 判据三态边界：manual 恒 false、duePassed 的「无截止 / 未到 / 已到」、checklistComplete 的
 *    「无复选框 / 部分勾 / 全勾」（后者是 fail-closed，无复选框不能算完成）。
 * 2. 幂等键：同规则同周期算出同一键（否则唯一索引挡不住重复建任务），跨周期必不同。
 * 3. 模板建任务：同周期第二次调用复用同一条，不新建。
 * 4. 双通道：预判成立时**不调用** agent（省 AI 调用）、后判成立时自动标 done 且审计 `source='rule'`。
 * 5. `manual` 判据即使任务开了 autoCompletable 也仍走 HITL（不许开关把「人确认」升级成全自动）。
 */

import {describe, expect, it, vi} from "vitest";

import type {PiRule, PiTaskTemplate} from "@/shared/Pi";
import {
  computeIdempotencyKey,
  computePeriodKey,
  computeTemplateDueAt,
  evaluateCompletionCriteria,
  renderTemplateTitle,
} from "@/shared/PiCompletionCriteria";
import {
  completeTaskByRule,
  ensureTemplateTask,
  PI_RULE_AUTO_COMPLETE_TOOL,
} from "@/server/pi/executor-task";
import {fireRule} from "@/server/pi/scheduling";
import {
  createRule,
  createTask,
  findTaskByIdempotencyKey,
  getRule,
  getTask,
} from "@/server/pi/store";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";
/** 2026-11-17 是周二（UTC），用来验证 ISO 周键的跨周行为。 */
const NOW = new Date("2026-11-17T02:00:00.000Z");

let sequence = 0;
function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}${String(sequence).padStart(10, "0")}`;
}

function toIsoText(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

describe("evaluateCompletionCriteria：三条确定性判据", () => {
  const view = (description: string, dueAt: string | null) => ({description, dueAt});

  it("manual 与 null（历史规则未配）恒不成立", () => {
    expect(evaluateCompletionCriteria({type: "manual"}, view("", null), NOW).satisfied).toBe(false);
    expect(evaluateCompletionCriteria(null, view("", null), NOW).satisfied).toBe(false);
  });

  it("duePassed：无截止时间 → 不成立（没有「到期」概念）", () => {
    expect(evaluateCompletionCriteria({type: "duePassed"}, view("", null), NOW).satisfied).toBe(false);
  });

  it("duePassed：未到点不成立、到点与已过点成立", () => {
    const future = toIsoText(new Date(NOW.getTime() + 3_600_000));
    const past = toIsoText(new Date(NOW.getTime() - 3_600_000));
    expect(evaluateCompletionCriteria({type: "duePassed"}, view("", future), NOW).satisfied).toBe(false);
    expect(evaluateCompletionCriteria({type: "duePassed"}, view("", past), NOW).satisfied).toBe(true);
    expect(evaluateCompletionCriteria({type: "duePassed"}, view("", toIsoText(NOW)), NOW).satisfied).toBe(true);
  });

  it("checklistComplete：一个复选框都没有 → 不成立（fail-closed）", () => {
    expect(evaluateCompletionCriteria({type: "checklistComplete"}, view("纯文字没有清单", null), NOW).satisfied)
      .toBe(false);
  });

  it("checklistComplete：部分勾不成立、全勾成立", () => {
    const half = "- [x] 第一步\n- [ ] 第二步";
    const all = "- [x] 第一步\n* [x] 第二步";
    expect(evaluateCompletionCriteria({type: "checklistComplete"}, view(half, null), NOW).satisfied).toBe(false);
    expect(evaluateCompletionCriteria({type: "checklistComplete"}, view(all, null), NOW).satisfied).toBe(true);
  });
});

describe("幂等键：同周期同键、跨周期不同", () => {
  it("daily：同一天同键，次日不同", () => {
    const tomorrow = new Date(NOW.getTime() + 86_400_000);
    expect(computePeriodKey("daily", NOW)).toBe("2026-11-17");
    expect(computePeriodKey("daily", tomorrow)).toBe("2026-11-18");
    expect(computeIdempotencyKey("r1", "daily", NOW)).toBe("r1:2026-11-17");
  });

  it("weekly：跨 ISO 周换键", () => {
    const nextWeek = new Date(NOW.getTime() + 7 * 86_400_000);
    expect(computePeriodKey("weekly", NOW)).not.toBe(computePeriodKey("weekly", nextWeek));
    expect(computePeriodKey("weekly", NOW)).toMatch(/^2026-W\d{2}$/u);
  });

  it("monthly：同月同键，跨月换键", () => {
    const sameMonth = new Date("2026-11-30T23:00:00.000Z");
    const nextMonth = new Date("2026-12-01T01:00:00.000Z");
    expect(computePeriodKey("monthly", NOW)).toBe("2026-11");
    expect(computePeriodKey("monthly", sameMonth)).toBe("2026-11");
    expect(computePeriodKey("monthly", nextMonth)).toBe("2026-12");
  });

  it("once：恒为 once", () => {
    expect(computePeriodKey("once", NOW)).toBe("once");
  });
});

describe("模板渲染与截止换算", () => {
  it("标题里的日期占位替换成当天（UTC）", () => {
    expect(renderTemplateTitle("周报 {{date}}", NOW)).toBe("周报 2026-11-17");
    expect(renderTemplateTitle("没有占位的标题", NOW)).toBe("没有占位的标题");
  });

  it("dueInDays 0 → 当天 0 点；7 → 七天后 0 点；未设 → null", () => {
    expect(computeTemplateDueAt(0, NOW)).toBe("2026-11-17 00:00:00");
    expect(computeTemplateDueAt(7, NOW)).toBe("2026-11-24 00:00:00");
    expect(computeTemplateDueAt(undefined, NOW)).toBeNull();
  });
});

/** 建一条 template 模式的执行器规则。 */
async function seedTemplateRule(
  db: PiSqliteDb,
  template: PiTaskTemplate,
  criteriaType: "manual" | "duePassed" | "checklistComplete" = "manual",
): Promise<string> {
  const ruleId = nextId("r");
  await createRule(db, OWNER, ruleId, {
    name: "模板执行器",
    kind: "executor",
    message: "把它做完",
    scheduleSpec: "every:60",
    timezone: "Asia/Shanghai",
    enabled: true,
    nextRunAt: toIsoText(NOW),
    template,
    completionCriteria: {type: criteriaType},
  });
  return ruleId;
}

async function loadRule(db: PiSqliteDb, ruleId: string): Promise<PiRule> {
  const rule = await getRule(db, OWNER, ruleId);
  if (!rule) throw new Error(`rule ${ruleId} missing`);
  return rule;
}

describe("ensureTemplateTask：同周期只建一条", () => {
  it("第二次调用复用同一条任务，不新建", async () => {
    const db = emptyPiDatabase();
    const template: PiTaskTemplate = {
      title: "每日复盘",
      period: "daily",
      autoCompletable: false,
    };
    const ruleId = await seedTemplateRule(db, template);
    const rule = await loadRule(db, ruleId);

    const first = await ensureTemplateTask(db, OWNER, rule, NOW);
    const second = await ensureTemplateTask(db, OWNER, rule, NOW);
    expect(first).not.toBeNull();
    expect(second?.id).toBe(first?.id);
    // 幂等键已落库，可按键点查
    const byKey = await findTaskByIdempotencyKey(db, OWNER, `${ruleId}:2026-11-17`);
    expect(byKey?.id).toBe(first?.id);
  });

  it("模板的 autoCompletable 继承到任务 ext2，来源规则写入 ext1", async () => {
    const db = emptyPiDatabase();
    const template: PiTaskTemplate = {title: "周报", period: "weekly", autoCompletable: true};
    const ruleId = await seedTemplateRule(db, template);
    const task = await ensureTemplateTask(db, OWNER, await loadRule(db, ruleId), NOW);
    expect(task?.autoCompletable).toBe(true);
    expect(task?.sourceRuleId).toBe(ruleId);
    expect(task?.idempotencyKey).toBe(`${ruleId}:2026-W47`);
  });
});

describe("completeTaskByRule：审计 source='rule'，且幂等", () => {
  it("标 done 并留一条 rule 来源审计；重复调用不再写", async () => {
    const db = emptyPiDatabase();
    const taskId = nextId("t");
    await createTask(db, OWNER, taskId, {title: "写代码"});

    const first = await completeTaskByRule(db, OWNER, taskId, NOW);
    expect(first).toBe(true);
    const task = await getTask(db, OWNER, taskId);
    expect(task?.status).toBe("done");

    const logs = db.database
      .prepare("SELECT tool, source FROM pi_action_log WHERE target_id = ?")
      .all(taskId) as {tool: string; source: string}[];
    expect(logs.length).toBe(1);
    expect(logs[0]?.tool).toBe(PI_RULE_AUTO_COMPLETE_TOOL);
    // 人工确认走 user，自动闭环走 rule —— 事后可区分
    expect(logs[0]?.source).toBe("rule");

    const second = await completeTaskByRule(db, OWNER, taskId, NOW);
    expect(second).toBe(false);
  });
});

describe("fireRule 双通道：预判不跑 agent / 后判自动完成 / manual 仍走 HITL", () => {
  it("duePassed + autoCompletable：预判成立直接标 done，agent 一次都不跑", async () => {
    const db = emptyPiDatabase();
    const taskId = nextId("t");
    await createTask(db, OWNER, taskId, {
      title: "过期任务",
      dueAt: toIsoText(new Date(NOW.getTime() - 3_600_000)),
      autoCompletable: true,
    });
    const ruleId = nextId("r");
    await createRule(db, OWNER, ruleId, {
      name: "到期自动关",
      kind: "executor",
      scheduleSpec: "every:60",
      timezone: "Asia/Shanghai",
      enabled: true,
      nextRunAt: toIsoText(NOW),
      linkedTaskId: taskId,
      completionCriteria: {type: "duePassed"},
    });

    const runner = vi.fn(async () => "不该被调用");
    const result = await fireRule(
      db, await loadRule(db, ruleId), OWNER, NOW, nextId("run"), undefined, runner,
    );

    expect(result.status).toBe("ok");
    expect(runner).not.toHaveBeenCalled();
    expect((await getTask(db, OWNER, taskId))?.status).toBe("done");
  });

  it("manual 判据 + autoCompletable=true：仍要跑 agent（开关不能把 HITL 升级成全自动）", async () => {
    const db = emptyPiDatabase();
    const taskId = nextId("t");
    await createTask(db, OWNER, taskId, {title: "人工确认任务", autoCompletable: true});
    const ruleId = nextId("r");
    await createRule(db, OWNER, ruleId, {
      name: "人确认执行器",
      kind: "executor",
      scheduleSpec: "every:60",
      timezone: "Asia/Shanghai",
      enabled: true,
      nextRunAt: toIsoText(NOW),
      linkedTaskId: taskId,
      completionCriteria: {type: "manual"},
    });

    const runner = vi.fn(async () => "已处理");
    const result = await fireRule(
      db, await loadRule(db, ruleId), OWNER, NOW, nextId("run"), undefined, runner,
    );

    expect(result.status).toBe("ok");
    expect(runner).toHaveBeenCalledTimes(1);
    // manual 永不自动完成，任务仍在推进中
    expect((await getTask(db, OWNER, taskId))?.status).not.toBe("done");
  });

  it("checklistComplete：agent 跑完把清单勾全 → 后判成立自动标 done", async () => {
    const db = emptyPiDatabase();
    const taskId = nextId("t");
    await createTask(db, OWNER, taskId, {
      title: "清单任务",
      description: "- [ ] 第一步",
      autoCompletable: true,
    });
    const ruleId = nextId("r");
    await createRule(db, OWNER, ruleId, {
      name: "清单执行器",
      kind: "executor",
      scheduleSpec: "every:60",
      timezone: "Asia/Shanghai",
      enabled: true,
      nextRunAt: toIsoText(NOW),
      linkedTaskId: taskId,
      completionCriteria: {type: "checklistComplete"},
    });

    // agent 干活的副作用：把复选框勾上（模拟 writeTask 改 description）
    const runner = vi.fn(async () => {
      db.database.prepare("UPDATE pi_task SET description = ? WHERE id = ?").run("- [x] 第一步", taskId);
      return "干完了";
    });
    const result = await fireRule(
      db, await loadRule(db, ruleId), OWNER, NOW, nextId("run"), undefined, runner,
    );

    expect(result.status).toBe("ok");
    expect(runner).toHaveBeenCalledTimes(1);
    expect((await getTask(db, OWNER, taskId))?.status).toBe("done");
  });
});
