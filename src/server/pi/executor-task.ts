/**
 * 执行器任务模块（ADR-0089 / ADR-0091）：规则按模板建任务 + 本轮跑成功即闭环。
 *
 * 两个动作都发生在 cron 里、无人监督，所以每个写入都自带「幂等条件 + 审计留痕」：
 * - 建任务：同一规则同一周期只建一条（唯一索引 `pi_task_idempotency` 硬保证）。
 * - 标 done：`completed_at IS NULL` 保证只成功一次，审计 `source='rule'`
 *   与人工确认的 `source='user'` 区分开，事后能追「这条 done 是机器判的还是人点的」。
 *
 * 「哪条规则完成的」怎么追：`pi_action_log` 没有规则列，也不该为它加一列（宽表膨胀）。
 * 链路是 `pi_rule_run`（run 自带 `rule_id`，其 `result` 里写了目标任务 id）→ `pi_task`。
 * 规则自己建的任务还额外有 `pi_task.ext1 = sourceRuleId` 直连。
 */

import {toIso} from "@/shared/DateTime";
import {PI_TASK_COMPLETE_TOOL} from "@/shared/Pi";
import type {PiRule, PiTask} from "@/shared/Pi";
import {
  computeIdempotencyKey,
  computeTemplateDueAt,
  renderTemplateTitle,
} from "@/shared/PiTaskTemplate";
import {randomShortUUID} from "@/shared/StringUtils";
import {prepareActionLog, snapshotFullRow} from "./action-log";
import {createTask, findTaskByIdempotencyKey, prepareUsage} from "./store";
import type {PiDb} from "./types";

/** 自动完成审计用的工具名（与 `PI_TASK_COMPLETE_TOOL` 的人确认路径区分）。 */
export const PI_RULE_AUTO_COMPLETE_TOOL = "ruleAutoComplete";

/**
 * 按规则模板取本期任务：已存在就复用，没有才建（ADR-0090 D2/D3）。
 *
 * 幂等键 = `<ruleId>:<periodKey>`，同规则同周期算出同一个键；先查后插。
 * 并发窗口内两条 cron 同时查到「不存在」，后一条 INSERT 会撞唯一索引抛错——
 * 这是**刻意保留的 fast-fail**：不 upsert、不吞错，本条规则记 failed，
 * 下一分钟重跑时先查已命中，自然恢复。
 *
 * `rule.taskTemplate` 为空（claim 模式或未配置）时返回 null，由调用方走 claim 分支。
 */
export async function ensureTemplateTask(
  db: PiDb,
  ownerUserId: string,
  rule: PiRule,
  now: Date,
): Promise<PiTask | null> {
  const template = rule.taskTemplate;
  if (template === null) return null;
  const idempotencyKey = computeIdempotencyKey(rule.id, template.period, now);
  const existing = await findTaskByIdempotencyKey(db, ownerUserId, idempotencyKey);
  if (existing !== null) return existing;
  return createTask(db, ownerUserId, randomShortUUID(), {
    title: renderTemplateTitle(template.title, now),
    description: template.description,
    priority: template.priority,
    // ADR-0094（D4）：执行器模板建的任务显式标 ai_agent（绕过 Zod schema，须在此写）。
    taskType: "ai_agent",
    dueAt: computeTemplateDueAt(template.dueInDays, now),
    projectKey: template.projectKey,
    sourceRuleId: rule.id,
    idempotencyKey,
  });
}

/**
 * 本轮跑成功后把任务标 done（ADR-0091）。
 *
 * 单 `db.batch`：标 done + 审计 + 用量。审计 `source='rule'`——它是「机器按规则收口」，
 * 区别于 `confirmTaskComplete` 的 `source='user'`（人点头确认）。审计里的 `target_id`
 * 是任务 id，任务的 `ext1` 本身就是来源规则 id，来源链路完整。
 *
 * 幂等：`completed_at IS NULL` 让重复调用第二次数不到行，返回 false 且不写审计。
 * 审计 guard 用「任务当前确实 status='done' 且 completed_at=本次时刻」判定，
 * 保证 UPDATE 真成功才留审计；同一秒的极端并发最多多写一条同源审计，不产生错误数据。
 *
 * 同一批里还会把该任务未决的完成提议置 `cancelled`：agent 常常先 `proposeTaskComplete`
 * 再被本轮自动闭环，留着那条待确认会让人点「确认」时撞版本冲突。取消语句同样以
 * 「本批刚写的审计行存在」为条件，自动完成没发生就不动任何待确认。
 */
export async function completeTaskByRule(
  db: PiDb,
  ownerUserId: string,
  taskId: string,
  now: Date,
): Promise<boolean> {
  // d1scan:ignore 主键 id 点查，单行。
  const fullRow = await db.prepare(
    "SELECT * FROM pi_task WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, taskId).first();
  if (!fullRow) throw new Error(`pi executor: task ${taskId} not found for auto-complete`);
  // 早退：已完成的任务直接返回 false，连 batch 都不开。挡掉「同秒重复调用」这种最常见重放。
  if (String(fullRow.completed_at ?? "") !== "" || String(fullRow.status ?? "") === "done") {
    return false;
  }

  const nowText = toIso(now);
  // 审计 guard 两个条件缺一不可：
  // ① 任务当前确实 done 且 completed_at == 本次时刻 → 说明这次 UPDATE 真改了行；
  // ② 审计表里还没有同 (tool, target_id, written_at) 的行 → 同秒并发/重放时第二条不再插。
  //    只靠 ① 不够：同一秒内第二次调用时行已是 done 且 completed_at 等于同一个 nowText，
  //    条件仍成立，会重复写一条审计并多加一次用量。
  const guard = {
    sql: "EXISTS (SELECT 1 FROM pi_task WHERE owner_user_id = ? AND id = ? AND status = 'done' AND completed_at = ?) "
      + "AND NOT EXISTS (SELECT 1 FROM pi_action_log WHERE owner_user_id = ? AND tool = ? AND target_id = ? AND written_at = ?)",
    binds: [ownerUserId, taskId, nowText, ownerUserId, PI_RULE_AUTO_COMPLETE_TOOL, taskId, nowText],
  };
  const results = await db.batch([
    db.prepare(
      "UPDATE pi_task SET status = 'done', completed_at = ?, updated_at = ? " +
        "WHERE owner_user_id = ? AND id = ? AND completed_at IS NULL",
    ).bind(nowText, nowText, ownerUserId, taskId),
    prepareActionLog(db, {
      ownerUserId,
      tool: PI_RULE_AUTO_COMPLETE_TOOL,
      targetTable: "pi_task",
      targetId: taskId,
      beforeJson: snapshotFullRow(fullRow),
      // **整行**快照（列白名单子集不够）：回滚时的等值比较要逐列对上，
      // 只写 status/completed_at 会让其余列对成 null，回滚守卫恒不成立（ADR-0080）。
      afterJson: snapshotFullRow({...fullRow, status: "done", completed_at: nowText, updated_at: nowText}),
      source: "rule",
      flag: "normal",
    }, nowText, randomShortUUID(), guard),
    prepareUsage(db, ownerUserId, {toolCalls: 1}, {guard}),
    // 自动已完成 → 同一任务上未决的完成提议没有意义了（点了也只会撞版本冲突）。
    // 条件里带「本批刚写的审计行存在」：自动完成没落成（guard 不过）时不碰任何待确认。
    db.prepare(
      "UPDATE pi_pending_action SET status = 'cancelled', resolved_at = ?, result = 'auto-completed', updated_at = ? " +
        "WHERE owner_user_id = ? AND target_id = ? AND tool = ? AND status = 'pending' " +
        "AND EXISTS (SELECT 1 FROM pi_action_log WHERE owner_user_id = ? AND tool = ? AND target_id = ? AND written_at = ?)",
    ).bind(
      nowText, nowText, ownerUserId, taskId, PI_TASK_COMPLETE_TOOL,
      ownerUserId, PI_RULE_AUTO_COMPLETE_TOOL, taskId, nowText,
    ),
  ]);
  return (results[0]?.meta?.changes ?? 0) > 0;
}
