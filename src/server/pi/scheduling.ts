/**
 * Pi 助手（ADR-0077）提醒调度层：执行到期规则、写执行记录、推进游标。
 *
 * 解析与「下一次触发」的数学在 `@/shared/PiSchedule`（前端表单要同一份算法做
 * 未来 3 次预览）。本文件只留依赖库/存储的部分。
 *
 * 触发通道复用项目既有的 cron（`maintenance.ts` scheduled 分支），每分钟一轮，
 * 最坏延迟 59 秒。ADR-0077 D2 原文写的是「每小时 cron、最坏 3599 秒」，
 * 该条已按本轮方案修订。
 */

import type {PiDb, PiRule, PiTask} from "./types";
import {
  PI_DIGEST_NOTIFICATION_FORMAT,
  PI_DIGEST_OPENING_MAX,
  PI_DIGEST_SECTION_LIMIT,
  PI_EXECUTOR_BATCH_MAX,
  PI_NOTIFICATION_BODY_MAX,
  PI_RULE_AGENT_PROMPT_PER_TICK,
  PI_RULE_DUE_LIMIT,
  PI_RULE_RUNNING_STALE_MS,
  PI_RULE_RUN_RESULT_MAX,
  type PiDigestNotification,
  type PiDigestSection,
  type PiDigestSectionType,
  type PiDigestTask as SharedPiDigestTask,
} from "@/shared/Pi";
import {
  computeNextRun,
  parseSchedule,
  tzOffsetMinutes,
  type PiSchedule,
} from "@/shared/PiSchedule";
import {localDayWindowUtc} from "@/shared/PiDueAt";
import {
  advanceRuleStatement,
  countOpenTasks,
  disableRule,
  disableRuleStatement,
  dueRules,
  finishRunStatement,
  getTask,
  hasFreshRunningRun,
  insertNotificationStatement,
  listDigestTasks,
  listDueTasksForExecutor,
  reclaimStaleRunningRuns,
  skipRule,
  startRun,
  toIso,
  type PiDigestTask,
} from "./store";
import {completeTaskByRule, ensureTemplateTask} from "./executor-task";
export type {PiSchedule};

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** 错过的容忍窗口：≤24h 补跑 1 次，>24h 跳过（推下一次，不补历史）。 */
const MISSED_RUN_TOLERANCE_MS = DAY_MS;

/** spec 非法 / 400 天内无合法时刻的统一错因（写进 run.error 与通知正文）。 */
const INVALID_SPEC_ERROR = "no valid schedule within 400 days";

/** agent_prompt 规则的 AI 调用入口：规则按 owner 执行；provider 是全站共享配置（ADR-0079）。 */
export type PiAgentPromptRunner = (rule: PiRule, ownerUserId: string) => Promise<string>;

/**
 * executor 规则的 AI 调用入口（ADR-0089 / ADR-0090）。
 *
 * 与裸 LLM `PiAgentPromptRunner` 并列：执行器挂任务域工具白名单、跑真工具循环，
 * 能读任务、调写任务工具干活。签名的 `task` 是**调用方已解析出的目标任务对象**
 * （claim 模式取规则绑定任务、template 模式取本期建/复用的任务、批次模式取当期捞到的任务），
 * 由 fireRule 保证非空。ADR-0094（D3）从 taskId 改为完整任务：runner 要读任务的
 * description 作为发给 AI 的指令，规则 message 只作执行器背景说明、不再下发。
 *
 * 返回 agent 干活摘要文本，与 agent_prompt 同样落 run.result。执行器持有 `writeTaskComplete`
 * 工具，可主动把目标任务标 done；它没调时，本轮跑成功（没抛异常）后由 fireRule 调
 * `completeTaskByRule` 兜底标完成（ADR-0091，两条路都幂等）。
 */
export type PiExecutorRunner = (
  rule: PiRule,
  ownerUserId: string,
  task: PiTask,
) => Promise<string>;

export interface PiFireResult {
  ruleId: string;
  status: "ok" | "failed" | "skipped";
  nextRunAt: string | null;
  error?: string;
}

/**
 * 执行结果落库前截断（D05）。
 *
 * `message` 有 2000 字符上限，但 `agent_prompt` 的 AI 输出没有；摘要虽按每段
 * 20 条收口，正文也可能被用户消息撑长。不截断时最坏 2000 行 × 50 KB = 100 MB 级。
 * 截到 8000 字符后最坏 2000 × 8 KB = 16 MB，且单条记录仍能完整显示摘要三段。
 */
function clampResult(text: string): string {
  if (text.length <= PI_RULE_RUN_RESULT_MAX) return text;
  return `${text.slice(0, PI_RULE_RUN_RESULT_MAX)}…（已截断）`;
}

/**
 * 通知正文单独收口到 2000 字符。
 *
 * 通知中心一次最多列 50 条，正文用 markdown 渲染；照搬 8000 字符的 run 上限会让
 * 「点开通知中心」这条路径最坏拉 50 × 8 KB = 400 KB 文本进浏览器。2000 字符够装
 * 下完整的三段摘要（20 + 20 行 ≈ 1500 字符），超出部分仍可在执行记录里看全文。
 */
function clampNotificationBody(text: string): string {
  if (text.length <= PI_NOTIFICATION_BODY_MAX) return text;
  return `${text.slice(0, PI_NOTIFICATION_BODY_MAX)}…（已截断）`;
}

/**
 * 每日摘要正文（决策 3：两段——已逾期 / 今天到期，参照 Talorys）。
 *
 * 时区口径：用**规则自己的 timezone** 判「今天」。按 UTC 判会把北京时间早上
 * 7 点的「今天」算成前一天 08:00 起，当天到期的任务会全部漏进已逾期。
 *
 * 区间用同格式（19 字符 UTC）字符串比较，不用 `datetime()`：
 * 前者 `EXPLAIN QUERY PLAN` 是双边界索引扫，后者上界退化成内存过滤（见方案 D04）。
 *
 * 返回**结构化对象**（不在这层拼措辞），由 `fireRule` 序列化成带 `pi.digest.v1`
 * 标记的 JSON 存进通知 `body`；章节标题 / 优先级 / 逾期天数的措辞由前端按 i18n
 * 渲染，库里只放稳定 token（任务标题、dueAt、priority、算好的 daysOverdue）。
 * 空章节不进 `sections`：今天到期 0 条就整段不出现，不再甩一个「—」占位。
 */
async function buildDigest(
  db: PiDb,
  rule: PiRule,
  ownerUserId: string,
  now: Date,
): Promise<PiDigestNotification> {
  const offset = tzOffsetMinutes(rule.timezone);
  if (offset === null) {
    // fast-fail：摘要按「当天」聚合，时区不认识就没法算一天从几点开始。
    throw new Error(`unsupported timezone for digest: ${rule.timezone}`);
  }
  const nowText = toIso(now);
  const today = localDayWindowUtc(now, offset);
  const probe = PI_DIGEST_SECTION_LIMIT + 1;

  const overdue = await listDigestTasks(db, ownerUserId, {from: "0000-01-01 00:00:00", to: nowText}, probe);
  // 今天剩余（now → 日终），不是「今日 00:00 → 日终」：后者会把今天早些时候到期的
  // 任务同时算进已逾期，两段合计比实际多算一遍。Talorys 用
  // `.filter(t => !overdue.some(o => o.id === t.id))` 去重（talorys-agent.ts:172），
  // 这里改在 SQL 边界上直接切干净，省一次内存过滤。
  const dueToday = await listDigestTasks(
    db,
    ownerUserId,
    {from: nowText, to: today.end},
    probe,
  );
  const openCount = await countOpenTasks(db, ownerUserId);

  const nowMs = now.getTime();
  const toSharedTask = (task: PiDigestTask, isOverdue: boolean): SharedPiDigestTask => ({
    title: task.title,
    dueAt: task.dueAt,
    priority: task.priority,
    // 逾期天数只对 overdue 段有意义：dueToday 一律 0，库里不落假数据（前一版对每行都算
    // ceil(负数)=0 再被 max(1,…) 抬成 1，今天到期的任务会存成「逾期 1 天」）。
    daysOverdue: isOverdue
      ? Math.max(1, Math.ceil((nowMs - Date.parse(`${task.dueAt.replace(" ", "T")}Z`)) / DAY_MS))
      : 0,
  });
  const buildSection = (
    type: PiDigestSectionType,
    rows: PiDigestTask[],
  ): PiDigestSection | null => {
    const total = rows[0]?.total ?? 0;
    if (total === 0) return null;
    const isOverdue = type === "overdue";
    return {
      type,
      count: total,
      tasks: rows.slice(0, PI_DIGEST_SECTION_LIMIT).map((task) => toSharedTask(task, isOverdue)),
    };
  };

  const sections = [
    buildSection("overdue", overdue),
    buildSection("dueToday", dueToday),
  ].filter((section): section is PiDigestSection => section !== null);

  const digest: PiDigestNotification = {
    // 开场白封顶 200 字符：它是规则里用户填的一句问候，撑满 2000 会把任务明细挤没。
    opening: rule.message.trim().slice(0, PI_DIGEST_OPENING_MAX),
    totalOpen: openCount,
    sections,
  };

  // 尺寸收口：通知 body 有 PI_NOTIFICATION_BODY_MAX(2000) 上限，而 JSON 被字符串硬截断
  // 会变成非法 JSON → 前端 parseDigestNotification 解析失败回落 markdown，元素化渲染失效。
  // 逐条丢尾部任务（保留 count，「还有 N 条」语义不变），直到序列化长度落进上限。
  // 丢的顺序从最后一个章节（dueToday，较不紧急）往前，overdue 明细留到最后。
  const serializedLength = (): number =>
    JSON.stringify({format: PI_DIGEST_NOTIFICATION_FORMAT, ...digest}).length;
  while (serializedLength() > PI_NOTIFICATION_BODY_MAX) {
    const target = [...digest.sections].reverse().find((section) => section.tasks.length > 0);
    if (!target) break;
    target.tasks.pop();
  }
  return digest;
}

/**
 * 成功通知的 statement（参照 Talorys `executeAutomation`）。
 *
 * Talorys 的三种 kind 在成功分支里都会 `notifications.create(...)`
 * （`talorys-agent.ts:161/179/192`）：提醒的价值就是「到点看见」，摘要的价值就是
 * 「每天看见」，agent_prompt 的价值就是「结果有人看」。只在失败时写通知，等于
 * 提醒永远不响 —— 用户要打开规则历史才知道几点该做什么。
 *
 * 条数上界：一条 `every:1` 规则 1440 条/天，`PI_NOTIFICATION_KEEP = 500` 每日裁剪
 * 收口，单账号最多留 500 条；正文按 `PI_NOTIFICATION_BODY_MAX = 2000` 截断。
 * 幂等：`id = runId` + `run_id` 唯一索引 + `INSERT OR IGNORE`，一次执行最多一条。
 */
function successNotificationStatement(
  db: PiDb,
  rule: PiRule,
  ownerUserId: string,
  runId: string,
  result: string,
  createdAt: string,
): ReturnType<typeof insertNotificationStatement> {
  return insertNotificationStatement(db, {
    id: runId,
    ownerUserId,
    ruleId: rule.id,
    runId,
    kind: rule.kind,
    status: "ok",
    title: rule.name,
    body: clampNotificationBody(result),
    createdAt,
  });
}

/**
 * 失败通知的 statement（D07 / D09）：连续失败只发首次。
 *
 * 判据是 `rule.lastStatus !== "failed"` —— 没有这一列时，一条每分钟失败的规则
 * 会产生 1440 条通知/天，把 500 条的通知表在 8 小时 20 分内刷穿。
 *
 * 正文只放错误原文，「执行失败」这几个字由前端按 `status` 渲染：库里存的是
 * 执行现场的快照，掺进界面措辞会让中英文界面看到同一句中文。
 */
function failureNotificationStatement(
  db: PiDb,
  rule: PiRule,
  ownerUserId: string,
  runId: string,
  error: string,
  createdAt: string,
): ReturnType<typeof insertNotificationStatement> | null {
  if (rule.lastStatus === "failed") return null;
  return insertNotificationStatement(db, {
    id: runId,
    ownerUserId,
    ruleId: rule.id,
    runId,
    kind: rule.kind,
    status: "failed",
    title: rule.name,
    body: clampNotificationBody(error),
    createdAt,
  });
}

/**
 * 执行一条规则：写执行记录 → 推进游标。
 *
 * - `reminder`：把 message 写进 `pi_rule_run.result`。
 * - `digest`：按严格三段聚合当天任务后写入（见 `buildDigest`）。
 * - `agent_prompt`：调一次注入的 runner（只读聚合，不写业务表）；未注入时记 failed。
 * - `once`：到点执行后关闭规则（D01：**不能**用 `computeNextRun` 的 null 判非法）。
 */
export async function fireRule(
  db: PiDb,
  rule: PiRule,
  ownerUserId: string,
  now: Date,
  runId: string,
  runner?: PiAgentPromptRunner,
  executorRunner?: PiExecutorRunner,
): Promise<PiFireResult> {
  const nowIsoText = toIso(now);
  const schedule = parseSchedule(rule.scheduleSpec);

  // D08：上一次还在跑（窗口内存在 running）就跳过本轮，不回收、不开新跑。
  // 每分钟 cron 下「还没跑完」是常态；无条件 reclaim 会把在跑的记录判 failed 再重跑一遍，
  // 一条 >60 秒的 agent_prompt 规则每个未完成分钟都多烧一次 AI 调用。
  const freshSince = toIso(new Date(now.getTime() - PI_RULE_RUNNING_STALE_MS));
  if (await hasFreshRunningRun(db, rule.id, freshSince)) {
    return {ruleId: rule.id, status: "skipped", nextRunAt: rule.nextRunAt};
  }
  // 只回收窗口外的残留（崩溃留下的 running 行），否则它会永久挂着。
  await reclaimStaleRunningRuns(db, rule.id);

  // 执行器目标解析 + G1-a 规则游标收敛闸门（ADR-0089 D6 / ADR-0090 D3/D4）：
  // claim 模式取规则绑定的任务，template 模式取本期建/复用的任务（幂等，同期只一条）。
  // 两种情况都算「本轮无活可干」——不跑 agent、不写 run、不增 run_count，
  // 只把 next_run_at 照常推进保持心跳：
  //   ① 目标不存在（模板为空 / 任务已删）；② 目标已 done。
  // 这直接终结「反复报同一件已办完的事」的原始痛点。
  // 闸门必须在 startRun 之前短路返回，否则会留下一条 running/ok 执行记录。
  // 无目标走 skip 而非 failed：表单允许「不指定（执行时自行查找任务）」，这种规则
  // 每次到点没有硬目标，记 failed 会刷屏，skip 才与文案承诺一致。
  let executorTask: PiTask | null = null;
  /** 批次模式（claim 不指定任务，ADR-0093 D1）：本轮要逐条处理的到期任务列表。非批次时为 null。 */
  let executorBatch: PiTask[] | null = null;
  /** 建/取目标时的异常先接住，等 `startRun` 之后走统一 failed 路径。 */
  let executorResolveError: string | null = null;
  if (rule.kind === "executor") {
    try {
      if (rule.taskTemplate !== null) {
        executorTask = await ensureTemplateTask(db, ownerUserId, rule, now);
      } else if (rule.linkedTaskId !== null) {
        const claimed = await getTask(db, ownerUserId, rule.linkedTaskId);
        // ADR-0094（D4/R5）：claim 认领到普通任务时拒绝执行——与「普通任务执行器跳过」
        // 同一条产品规则。记 resolveError 走统一 failed 路径，不标完成、不跑 agent。
        if (claimed !== null && claimed.taskType !== "ai_agent") {
          throw new Error(`linked task ${claimed.id} is not an AI Agent task`);
        }
        executorTask = claimed;
      } else {
        // claim 不指定任务：自行捞一批到期/逾期未完成任务逐条执行（ADR-0093 D1）。
        executorBatch = await listDueTasksForExecutor(db, ownerUserId, nowIsoText, PI_EXECUTOR_BATCH_MAX);
      }
    } catch (error) {
      // 建任务可能撞唯一索引（多实例/重放 cron）：**不能让它冒泡出 fireRule**，
      // 否则 scanDueRules 整轮扫描被一条规则的异常打断，同批后面的规则全都不跑。
      executorResolveError = error instanceof Error ? error.message : String(error);
    }
    if (executorResolveError === null) {
      // 单目标：无目标或目标已完成 = 本轮无活可干；批次：到期任务为空 = 同样无活可干。
      const idle = executorBatch !== null
        ? executorBatch.length === 0
        : (executorTask === null || executorTask.status === "done");
      if (idle) {
        const nextRun = schedule === null ? null : computeNextRun(rule.scheduleSpec, rule.timezone, now);
        const nextRunIso = nextRun ? toIso(nextRun) : null;
        if (nextRunIso !== null) await skipRule(db, rule.id, nextRunIso);
        return {ruleId: rule.id, status: "skipped", nextRunAt: nextRunIso};
      }
    }
  }

  if (schedule === null) {
    await startRun(db, runId, rule.id);
    const statements = [
      finishRunStatement(db, runId, "failed", null, INVALID_SPEC_ERROR),
      disableRuleStatement(db, rule.id, "failed"),
    ];
    const note = failureNotificationStatement(db, rule, ownerUserId, runId, INVALID_SPEC_ERROR, nowIsoText);
    if (note) statements.push(note);
    await db.batch(statements);
    return {ruleId: rule.id, status: "failed", nextRunAt: null, error: INVALID_SPEC_ERROR};
  }

  // once 分流（D01）：`computeNextRun` 对已到期的 once 返回 null（「没有下一次」），
  // 若照旧当「spec 非法」处理，一次性提醒 100% 首次执行即失败并被自动关闭。
  const isOnce = schedule.kind === "once";

  await startRun(db, runId, rule.id);
  try {
    // 建/取目标时接住的异常，在这里走正常的 failed 路径（写 run + 通知 + 推游标）。
    if (executorResolveError !== null) throw new Error(executorResolveError);
    let result: string;
    if (rule.kind === "agent_prompt") {
      if (!runner) {
        throw new Error("agent prompt runner not wired by the caller");
      }
      result = await runner(rule, ownerUserId);
    } else if (rule.kind === "executor") {
      if (!executorRunner) {
        throw new Error("executor runner not wired by the caller");
      }
      if (executorBatch !== null) {
        // 批次模式（claim 不指定任务，ADR-0093 D1/D3）：逐条跑 agent + 标完成。
        // 一条失败不中断整轮——该条保持原状态（下一轮重试），失败原因记进批次结果，
        // 继续下一条。整轮结果汇总进 run.result，随成功通知发出。
        const lines: string[] = [];
        let completedCount = 0;
        let failedCount = 0;
        for (const task of executorBatch) {
          try {
            const agentResult = await executorRunner(rule, ownerUserId, task);
            const completed = await completeTaskByRule(db, ownerUserId, task.id, now);
            if (completed) completedCount += 1;
            lines.push(`【已完成】${task.title}${agentResult.trim() === "" ? "" : ` — ${clampResult(agentResult)}`}`);
          } catch (error) {
            failedCount += 1;
            const reason = error instanceof Error ? error.message : String(error);
            lines.push(`【失败】${task.title} — ${reason}`);
          }
        }
        result = `本轮到期任务 ${executorBatch.length} 条：完成 ${completedCount} 条，失败 ${failedCount} 条。\n`
          + lines.join("\n");
      } else {
        // 单目标模式（claim 绑定固定任务 / template 建任务，ADR-0091 收口规则不变）：
        // 跑 agent → 能走到这里就说明本轮没抛异常 → 标完成。
        const target = executorTask;
        if (target === null) throw new Error("executor target not resolved by the gate");
        const agentResult = await executorRunner(rule, ownerUserId, target);
        const completed = await completeTaskByRule(db, ownerUserId, target.id, now);
        result = completed
          ? `${agentResult}\n\n本轮执行成功，已自动标完成。`
          : agentResult;
      }
    } else if (rule.kind === "digest") {
      const digest = await buildDigest(db, rule, ownerUserId, now);
      // 序列化成带 pi.digest.v1 标记的 JSON，前端 parseDigestNotification 据此走元素化渲染；
      // 没有标记的历史通知回落 markdown。clampResult 对结构化 JSON 仍兜底（极限大摘要）。
      result = JSON.stringify({format: PI_DIGEST_NOTIFICATION_FORMAT, ...digest});
    } else {
      result = rule.message;
    }

    // once 用完即关（D02）：`enabled` 必须跟着「还有没有下一次」走，
    // 否则会落成 enabled=1 + next_run_at=NULL 的僵尸行（dueRules 要求 NOT NULL，永不再扫）。
    const nextRun = isOnce ? null : computeNextRun(rule.scheduleSpec, rule.timezone, now);
    const nextRunIso = nextRun ? toIso(nextRun) : null;
    const body = clampResult(result);
    // 终结执行记录 + 推进游标必须原子：否则「记了 ok 但游标没推」会让下一分钟
    // cron 把同一条规则再跑一遍（重复执行 / run_count 多加）。db.batch 整批回滚。
    // 成功通知与这两条同批：通知写入与记录写入要么都成、要么都不成。
    await db.batch([
      finishRunStatement(db, runId, "ok", body, null),
      advanceRuleStatement(db, rule.id, nowIsoText, nextRunIso, nextRunIso !== null, "ok"),
      successNotificationStatement(db, rule, ownerUserId, runId, body, nowIsoText),
    ]);
    return {ruleId: rule.id, status: "ok", nextRunAt: nextRunIso};
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const nextRun = isOnce ? null : computeNextRun(rule.scheduleSpec, rule.timezone, now);
    const nextRunIso = nextRun ? toIso(nextRun) : null;
    // 失败仍推进游标：否则同一规则每分钟重复失败，无限堆积执行记录。同样原子提交。
    const statements = [
      finishRunStatement(db, runId, "failed", null, message),
      advanceRuleStatement(db, rule.id, nowIsoText, nextRunIso, nextRunIso !== null, "failed"),
    ];
    const note = failureNotificationStatement(db, rule, ownerUserId, runId, message, nowIsoText);
    if (note) statements.push(note);
    await db.batch(statements);
    return {ruleId: rule.id, status: "failed", nextRunAt: nextRunIso, error: message};
  }
}

/**
 * cron 入口：扫到期规则并逐条执行。
 *
 * 错过判定（方案 §17-D2）：`next_run_at` 落后 **≤ 24 小时**视为「刚错过」，补跑 1 次；
 * 落后 **> 24 小时**视为陈旧触发点，**不补跑** —— 只把 next_run_at 推到下一次，
 * 不写执行记录、不增 run_count（否则一天没开机的实例会把积压全部补跑一遍）。
 *
 * `once` 的 >24h 错过是**正常终结**（一次性提醒错过了就是错过了），直接关规则，
 * 不记 failed —— 否则用户会在历史里看到一堆「no valid schedule」的无意义失败。
 *
 * 单轮预算（D13）：cron 从每小时收紧到每分钟后，单次 Worker 调用要处理的是「一分钟内
 * 到期的规则」。每条规则 4–5 次 D1 子请求，100 条就是 400–500 次，仍留在 Workers
 * 单次调用 1000 子请求上限之内。`agent_prompt` 与 `executor` 合设 20 次 AI 调用上限
 * （`PI_RULE_AGENT_PROMPT_PER_TICK`）—— 前者是一条裸调用，后者是一整轮工具循环，
 * 突发 100 条会把账号的速率限制一次打满。
 */
export async function scanDueRules(
  db: PiDb,
  now: Date,
  newRunId: () => string,
  runner?: PiAgentPromptRunner,
  executorRunner?: PiExecutorRunner,
  limit = PI_RULE_DUE_LIMIT,
): Promise<PiFireResult[]> {
  const due = await dueRules(db, toIso(now), limit);
  const results: PiFireResult[] = [];
  let aiCalls = 0;
  for (const rule of due) {
    // 逐条隔离：单条规则的 D1 抖动（如 startRun 抛错）不得中断整批扫描，
    // 否则当分钟剩余到期规则全部不执行。这里记一条 failed，游标不推，下一分钟重扫。
    try {
      if (!shouldRunMissed(now, rule)) {
        const schedule = parseSchedule(rule.scheduleSpec);
        if (schedule?.kind === "once") {
          // 正常终结：不写 last_status（见 disableRuleStatement 注释），也不记 failed。
          await disableRule(db, rule.id);
          results.push({ruleId: rule.id, status: "ok", nextRunAt: null});
          continue;
        }
        const next = computeNextRun(rule.scheduleSpec, rule.timezone, now);
        if (next === null) {
          await disableRule(db, rule.id, "failed");
          results.push({
            ruleId: rule.id, status: "failed", nextRunAt: null, error: INVALID_SPEC_ERROR,
          });
        } else {
          await skipRule(db, rule.id, toIso(next));
          results.push({ruleId: rule.id, status: "skipped", nextRunAt: toIso(next)});
        }
        continue;
      }
      // `agent_prompt` 与 `executor` 都要消耗上游 AI 调用：前者一次裸调用，后者一次
      // 工具循环（命中已成立判据时会在 `fireRule` 里跳过 agent，但那只在 fireRule 内部才知道）。
      // 按最坏情况一律计入同一配额，防止 100 条执行器规则同分钟把速率限制打满
      // （ADR-0089 后果段「沿用既有单轮预算」）。
      if (rule.kind === "agent_prompt" || rule.kind === "executor") {
        if (aiCalls >= PI_RULE_AGENT_PROMPT_PER_TICK) {
          // 本轮 AI 配额已满：游标不推，下一分钟接着跑。到期顺序是
          // `ORDER BY next_run_at ASC`，所以被压在后面的总是最晚到期的那些。
          continue;
        }
        aiCalls += 1;
      }
      results.push(await fireRule(db, rule, rule.ownerUserId, now, newRunId(), runner, executorRunner));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.push({
        ruleId: rule.id, status: "failed", nextRunAt: rule.nextRunAt, error: message,
      });
    }
  }
  return results;
}

/** 刚错过（≤24h）或无 next_run_at → 该跑；落后 >24h → 跳过（推下一次）。 */
export function shouldRunMissed(now: Date, rule: PiRule): boolean {
  if (!rule.nextRunAt) return true;
  const scheduled = Date.parse(rule.nextRunAt);
  if (Number.isNaN(scheduled)) return true;
  return now.getTime() - scheduled <= MISSED_RUN_TOLERANCE_MS;
}
