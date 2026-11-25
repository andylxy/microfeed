/**
 * Pi 工具层装配（2026-11-25「每工具一文件」拆分后在此聚合）。
 *
 * 两份名单 + SYSTEM_PROMPT + 两个聚合器（businessReadTools / writeTools）+ 两个装配器
 * （installPiTools / executorToolset）都聚在本文件。工具实现分散在 `catalog/` `memory/`
 * `task/` `proposal/` `time/` 各文件，本文件 import 全部 22 个 builder 组装。
 *
 * 三条硬约束（与拆分前一致）：
 * 1. **账号隔离靠闭包**——`ownerUserId` 由 DO 在装配时传入并固化，21 个对话工具的参数
 *    schema 里**没有** ownerUserId 字段，模型无法通过参数越权读写别的账号。
 * 2. **自动写不单独成事务**——目标表写 + `prepareActionLog` + `prepareUsage` 塞进同一个
 *    `db.batch`，任一步失败整批回滚。
 * 3. 执行器白名单（`PI_EXECUTOR_TOOL_NAMES`）只在那条路径装配，不进对话全量集。
 */

import {defineExtension, section} from "@earendil-works/pi-durable";
import type {Registry} from "@earendil-works/pi-durable";
import {PI_TIMEZONE} from "@/shared/PiSchedule";
import {AppError} from "@/shared/errors";
import type {PiDb} from "../types";
import {PI_ERRORS} from "../errors";
import type {PiToolContext} from "./shared";
import {timeNowTool} from "./time/now";
import {catalogSearchBooksTool} from "./catalog/search-books";
import {catalogGetBookTool} from "./catalog/get-book";
import {catalogListChaptersTool} from "./catalog/list-chapters";
import {catalogGetReceiptTool} from "./catalog/get-receipt";
import {catalogGetFangTool} from "./catalog/get-fang";
import {catalogGetFangBodyTool} from "./catalog/get-fang-body";
import {catalogGetYaoTool} from "./catalog/get-yao";
import {factSearchTool} from "./memory/fact-search";
import {factGetTool} from "./memory/fact-get";
import {noteSearchTool} from "./memory/note-search";
import {noteGetTool} from "./memory/note-get";
import {writeFactTool} from "./memory/write-fact";
import {writeFactCorrectTool} from "./memory/write-fact-correct";
import {writeNoteTool} from "./memory/write-note";
import {taskListTool} from "./task/task-list";
import {ruleListTool} from "./task/rule-list";
import {writeTaskTool} from "./task/write-task";
import {writeTaskCompleteTool} from "./task/write-task-complete";
import {writeTaskUpdateTool} from "./task/write-task-update";
import {proposeRuleChangeTool} from "./proposal/propose-rule-change";
import {proposeTaskCompleteTool} from "./proposal/propose-task-complete";

/** 扩展名：registry 内唯一；`HarnessSettings.extensions` 缺省时「已安装即选中」。 */
export const PI_TOOL_EXTENSION = "pi.tools";

/** 21 个工具的名单（对话全量集的单一真源）。ADR-0089 新增 proposeTaskComplete。 */
export const PI_TOOL_NAMES = [
  "timeNow",
  "catalogSearchBooks",
  "catalogGetBook",
  "catalogListChapters",
  "catalogGetReceipt",
  "catalogGetFang",
  "catalogGetFangBody",
  "catalogGetYao",
  "factSearch",
  "factGet",
  "noteSearch",
  "noteGet",
  "taskList",
  "ruleList",
  "writeFact",
  "writeFactCorrect",
  "writeNote",
  "writeTask",
  "writeTaskComplete",
  "proposeRuleChange",
  "proposeTaskComplete",
] as const;

/**
 * 执行器白名单的名单（ADR-0090 D4）。`writeTaskUpdate` 只在这里出现——对话全量集不装它，
 * 人改任务内容走后台表单，不需要助手代劳。
 */
export const PI_EXECUTOR_TOOL_NAMES = [
  "timeNow",
  "taskList",
  "writeTask",
  "writeTaskUpdate",
  "writeTaskComplete",
] as const;

const SYSTEM_PROMPT = [
  "你是 microfeed 后台里的个人助手，持有 21 个工具。",
  "读数据：catalogSearchBooks / catalogGetBook / catalogListChapters / catalogGetReceipt /",
  "catalogGetFang / catalogGetFangBody / catalogGetYao 查书目与中医内容；",
  "factSearch / factGet / noteSearch / noteGet / taskList / ruleList 查用户自己的记忆、笔记、任务与提醒。",
  `timeNow 取当前时间（${PI_TIMEZONE} 本地时间 + UTC + 今天日期）。`,
  "写数据：writeFact / writeFactCorrect / writeNote / writeTask / writeTaskComplete 直接落库，",
  "每次都会写审计日志，用户可在后台「审计日志」里逐条查看写了什么、必要时手工改回——",
  "所以只在确有长期价值时写，不要重复写同一条。",
  "改提醒规则只能用 proposeRuleChange，它只生成待确认动作，不会立即生效；告诉用户去「规则待确认」确认。",
  "检索中文用短关键词（2-4 字），工具内部逐字分词做短语匹配；查卷章正文必须给 chapterId。",
  `凡是涉及时间——写 writeTask 的 dueAt、定 once 提醒的时刻、理解「今天 / 明天 / 早上8点」——`,
  `都必须先调 timeNow 拿到今天日期与 ${PI_TIMEZONE} 偏移，不要凭记忆猜日期。`,
  `落库时间一律存 UTC：${PI_TIMEZONE} 本地时间减 8 小时即 UTC（例：${PI_TIMEZONE} 2026-11-23 08:00 = UTC 2026-11-23 00:00）。`,
].join("\n");

/** 6 个业务读工具聚合（原 businessReadTools，改 import 来源为各工具文件）。 */
function businessReadTools(context: PiToolContext) {
  return [
    factSearchTool(context),
    factGetTool(context),
    noteSearchTool(context),
    noteGetTool(context),
    taskListTool(context),
    ruleListTool(context),
  ];
}

/** 5 个自动写工具聚合（原 writeTools，改 import 来源为各工具文件）。 */
function writeTools(context: PiToolContext) {
  return [
    writeFactTool(context),
    writeFactCorrectTool(context),
    writeNoteTool(context),
    writeTaskTool(context),
    writeTaskCompleteTool(context),
  ];
}

/**
 * 执行器 agent 的工具白名单装配（ADR-0089 / ADR-0091）。名单真源 `PI_EXECUTOR_TOOL_NAMES`。
 *
 * 执行器规则只管任务域：读任务（taskList）+ 新建任务（writeTask）+ 修订任务的标题/优先级
 * （writeTaskUpdate）+ 把任务标完成（writeTaskComplete）+ 时间（timeNow）。
 *
 * **标完成双保险**：AI 干完活可自己调 `writeTaskComplete` 把目标任务标 done；即便它没调，
 * 本轮 agent 跑成功（没抛异常）后 fireRule 仍调 `completeTaskByRule` 兜底标完成（ADR-0091）。
 * 两条路都幂等（`completed_at IS NULL`），重复标不会重复写审计。后端执行计划按 cron 无人实时
 * 驱动，跑完一轮就收口，不开人工确认工单——任务本身就是人预先确认过的意图载体。
 * **不改 description / due_at**：这两列归人维护，都不在 writeTaskUpdate 的可写面里；
 * 清单由人在任务页勾，截止由人设。
 * 越权工具（writeFact / writeNote / proposeRuleChange / proposeTaskComplete / catalog* /
 * factSearch / noteSearch）一律不给——无人监督跑，最小权限。
 *
 * 与对话 DO 用的全量集（installPiTools）各走各的装配，不互相污染。复用既有工具定义
 * （禁造轮子）：任务读写沿用 writeTaskTool / writeTaskUpdateTool / writeTaskCompleteTool，
 * 落库 + 审计 + 用量逻辑与对话工具完全一致。
 */
export function executorToolset(context: PiToolContext) {
  return [
    timeNowTool(),
    taskListTool(context),
    writeTaskTool(context),
    writeTaskUpdateTool(context),
    writeTaskCompleteTool(context),
  ];
}

/**
 * 装配 21 个工具 + 1 段 system prompt 到 registry。
 *
 * `ownerUserId` 由 DO 在首次 RPC 时传入并固化进闭包；同一 DO 实例上二次传入不同账号
 * 由 `PiAssistant.claimOwner()` 拒掉，工具层只负责「拿到的账号就是唯一账号」。
 */
export function installPiTools(
  registry: Registry,
  db: PiDb,
  ownerUserId: string,
): void {
  if (ownerUserId.trim() === "") throw new AppError(PI_ERRORS.invalidInput, 400);
  const context: PiToolContext = {db, ownerUserId};
  registry.install(defineExtension({
    name: PI_TOOL_EXTENSION,
    tools: [
      timeNowTool(),
      ...[
        catalogSearchBooksTool(context),
        catalogGetBookTool(context),
        catalogListChaptersTool(context),
        catalogGetReceiptTool(context),
        catalogGetFangTool(context),
        catalogGetFangBodyTool(context),
        catalogGetYaoTool(context),
      ],
      ...businessReadTools(context),
      ...writeTools(context),
      proposeRuleChangeTool(context),
      proposeTaskCompleteTool(context),
    ],
    sections: [section("pi-system", () => SYSTEM_PROMPT)],
  }));
}
