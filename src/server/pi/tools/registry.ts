/**
 * Pi 工具层装配（2026-11-25「每工具一文件」拆分后在此聚合）。
 *
 * 两份名单 + SYSTEM_PROMPT + 对话工具表（`CONVERSATION_BUILDERS`）+ 两个装配器
 * （installPiTools / executorToolset）都聚在本文件。工具实现分散在 `catalog/` `memory/`
 * `task/` `proposal/` `time/` `weather/` 各文件，本文件 import 全部 23 个 builder 组装。
 *
 * 三条硬约束（与拆分前一致）：
 * 1. **账号隔离靠闭包**——`ownerUserId` 由 DO 在装配时传入并固化，22 个对话工具的参数
 *    schema 里**没有** ownerUserId 字段，模型无法通过参数越权读写别的账号。
 * 2. **自动写不单独成事务**——目标表写 + `prepareActionLog` + `prepareUsage` 塞进同一个
 *    `db.batch`，任一步失败整批回滚。
 * 3. 执行器白名单（`PI_EXECUTOR_TOOL_NAMES`）只在那条路径装配，不进对话全量集。
 */

import {defineExtension, section} from "@earendil-works/pi-durable";
import type {Registry} from "@earendil-works/pi-durable";
import {PI_TIMEZONE} from "@/shared/PiSchedule";
import {PI_TIME_TOOL_NAME, isSafePiProviderUrl, type PiToolCategory} from "@/shared/Pi";
import {AppError} from "@/shared/errors";
import type {PiDb} from "../types";
import {PI_ERRORS} from "../errors";
import {getBasePersona} from "../base-persona-store";
import {
  getDisabledToolNames,
  readToolKeyCipher,
  readToolBaseUrl,
  readToolHeadersCipher,
  decryptToolHeaders,
} from "../tool-registry-store";
import {decryptProviderKey, type ProviderKeyEnv} from "../key-crypto";
import type {PiToolContext, PiToolConfigRequirement, BuilderWithConfig} from "./shared";

export type {PiToolConfigRequirement, BuilderWithConfig} from "./shared";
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
import {weatherCurrentTool} from "./weather/current";

/** 扩展名：registry 内唯一；`HarnessSettings.extensions` 缺省时「已安装即选中」。 */
export const PI_TOOL_EXTENSION = "pi.tools";

/** 22 个工具的名单（对话全量集的单一真源）。ADR-0089 新增 proposeTaskComplete。 */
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
  "weatherCurrent",
] as const;

/** 工具名联合类型（`PI_TOOL_NAMES` 的 `as const` 元素），配置清单按它做完整性约束。 */
export type PiToolName = (typeof PI_TOOL_NAMES)[number];

/** 配置需求类型定义在 `tools/shared.ts`（builder 可直接引用），本文件 re-export 保持 API 兼容。 */

/**
 * 对话工具名 → builder（ADR-0105 D2）。22 个对话 builder，**不含**执行器专用的
 * `writeTaskUpdate`——它不参与配置声明派生，否则派生表多 1 行触发 PITOOLCFG-002 与装载自检。
 *
 * 这张表把「工具名」与「工具文件里的 builder」绑在一起：配置声明从 builder 的 `.config`
 * 派生，工具删了声明自动消失，满足「只有存在工具时才表示需要 key」。
 */
const CONVERSATION_BUILDERS: Record<PiToolName, BuilderWithConfig> = {
  timeNow: timeNowTool,
  catalogSearchBooks: catalogSearchBooksTool,
  catalogGetBook: catalogGetBookTool,
  catalogListChapters: catalogListChaptersTool,
  catalogGetReceipt: catalogGetReceiptTool,
  catalogGetFang: catalogGetFangTool,
  catalogGetFangBody: catalogGetFangBodyTool,
  catalogGetYao: catalogGetYaoTool,
  factSearch: factSearchTool,
  factGet: factGetTool,
  noteSearch: noteSearchTool,
  noteGet: noteGetTool,
  taskList: taskListTool,
  ruleList: ruleListTool,
  writeFact: writeFactTool,
  writeFactCorrect: writeFactCorrectTool,
  writeNote: writeNoteTool,
  writeTask: writeTaskTool,
  writeTaskComplete: writeTaskCompleteTool,
  proposeRuleChange: proposeRuleChangeTool,
  proposeTaskComplete: proposeTaskCompleteTool,
  weatherCurrent: weatherCurrentTool,
};

/**
 * 全量对话工具 → 连接配置需求（ADR-0104 → ADR-0105 D2 改为派生）。
 *
 * 从 {@link CONVERSATION_BUILDERS} 的 `.config` 派生，每个工具文件的声明就是唯一真源。
 * `Record<PiToolName, …>` 类型约束保留：漏一个 builder → CONVERSATION_BUILDERS 报属性缺失。
 * 完整性由 builder 类型（`BuilderWithConfig.config` 必需）+ `assertEveryBuilderHasConfig()` 保障。
 */
export const PI_TOOL_CONFIG_REQUIREMENTS: Record<PiToolName, PiToolConfigRequirement> =
  Object.fromEntries(
    (Object.keys(CONVERSATION_BUILDERS) as PiToolName[]).map((name) => [
      name, CONVERSATION_BUILDERS[name].config,
    ]),
  ) as Record<PiToolName, PiToolConfigRequirement>;

/**
 * 读单个工具的配置需求。走 `Object.hasOwn` 判断键存在：调用方可能拿到库里的陌生名字
 * （例如旧版本残留行），返回 `undefined` 表示「未登记、按无需配置处理」，不抛错。
 */
export function piToolConfigRequirement(name: string): PiToolConfigRequirement | undefined {
  return Object.hasOwn(PI_TOOL_CONFIG_REQUIREMENTS, name)
    ? PI_TOOL_CONFIG_REQUIREMENTS[name as PiToolName]
    : undefined;
}

/**
 * 「该工具是否需要任一类外部连接配置」的唯一判定（ADR-0104，ADR-0106 改判定形态）。
 *
 * 三属性必填后，判定从「键存不存在」变成「值开没开」：`key` / `url` 取 `true` 才算声明，
 * `headers` 取 `false` 表示不使用。装配门控（{@link resolveToolConfigs} 的前置筛选）、
 * 管理页列表（`hasExternalConfig`）与配置清单门禁脚本三处共用本函数，避免三处各写一遍
 * or 判断而慢慢漂移。未登记的工具返回 `false`（库里旧版本残留行按内部工具处理）。
 */
export function hasExternalToolConfig(requirement: PiToolConfigRequirement | undefined): boolean {
  if (requirement === undefined) return false;
  return requirement.key || requirement.url || requirement.headers !== false;
}

/**
 * 配置清单与工具名清单的双向一致性自检（ADR-0104），装载即跑。
 *
 * 类型系统已能拦住漏登记与多登记；本函数兜的是绕过类型的情形（`as any` 注入、import
 * 顺序异常、清单被整体替换）。照 `assertCategoriesCoverAllTools` 的范式——宁可装载期
 * 抛错，也不让管理页静默少一个配置区。
 */
function assertConfigRequirementsCoverAllTools(): void {
  const declared = Object.keys(PI_TOOL_CONFIG_REQUIREMENTS);
  const known = new Set<string>(PI_TOOL_NAMES);
  const missing = PI_TOOL_NAMES.filter((name) => !Object.hasOwn(PI_TOOL_CONFIG_REQUIREMENTS, name));
  const unknown = declared.filter((name) => !known.has(name));
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      `PI_TOOL_CONFIG_REQUIREMENTS 与 PI_TOOL_NAMES 不一致：未登记 [${missing.join(", ")}]，` +
        `多余登记 [${unknown.join(", ")}]`,
    );
  }
}

/** 三属性键名（ADR-0106：一个都不能省，装载自检与门禁 009 共用同一份清单口径）。 */
const CONFIG_KEYS = ["key", "url", "headers"] as const;

/**
 * 每个 builder 的 `.config` 存在性 + 三属性完整性 + 值形状自检（ADR-0105 D2 / ADR-0106）。
 *
 * `assertConfigRequirementsCoverAllTools` 派生后 missing/unknown 恒为 0（检测力降级），
 * 本函数补上真正的检测力：遍历 22 个 builder，检查 `.config` 是对象、三个键都在、值合法。
 * 缺 1 处抛 1 条含工具名的错——「工具存在才有声明」与「三属性必须显式表态」由装载期兜住。
 *
 * 这是漏挂/漏写的第一道拦截（早于门禁 008/009）：import 期就抛错，进程直接起不来。
 */
function assertEveryBuilderHasConfig(): void {
  const problems: string[] = [];
  for (const [name, builder] of Object.entries(CONVERSATION_BUILDERS)) {
    const config: unknown = builder.config;
    if (config === null || typeof config !== "object") {
      problems.push(`${name}: 未挂 .config`);
      continue;
    }
    const record = config as Record<string, unknown>;
    const missing = CONFIG_KEYS.filter((key) => !Object.hasOwn(record, key));
    if (missing.length > 0) {
      problems.push(`${name}: 缺少 ${missing.join(" / ")}`);
      continue;
    }
    if (typeof record.key !== "boolean") problems.push(`${name}: key 必须是 true / false`);
    if (typeof record.url !== "boolean") problems.push(`${name}: url 必须是 true / false`);
    const headers = record.headers;
    if (headers !== false && headers !== "optional" && headers !== "required") {
      problems.push(`${name}: headers 必须是 false / "optional" / "required"`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`工具 builder 的 config 声明不合规：${problems.join("；")}`);
  }
}

/**
 * 工具分类（用户 2026-11-26「分组树按分类加载」）：对话 22 工具按域分 6 组，供 `pi/tools`
 * 管理页左栏 `AdminGroupTree` 分组导航。分类是**代码组织事实**（与 `catalog/` `memory/`
 * `task/` `proposal/` `time/` 子目录一一对应），不是运行时数据——故与 `PI_TOOL_NAMES` 同层
 * 用代码常量承载，不进 `pi_tool_registry`（该表只存启停位一个真源）。
 *
 * 只存 `key` + `names`：分类的展示名走 i18n（`pi.tools.category.<key>`，前端 `t()` 取），
 * 与全站 UI 文案同一口径，不在此硬编码第二份标签。名单真源仍是 `PI_TOOL_NAMES`：本表把
 * 22 个名字归组，装载即自检「不重不漏」（见 `assertCategoriesCoverAllTools`），分类清单与
 * 工具清单漂移会在首次加载抛错，杜绝静默漏工具。
 */
export const PI_TOOL_CATEGORIES = [
  {key: "time", names: ["timeNow"]},
  {
    key: "catalog",
    names: [
      "catalogSearchBooks",
      "catalogGetBook",
      "catalogListChapters",
      "catalogGetReceipt",
      "catalogGetFang",
      "catalogGetFangBody",
      "catalogGetYao",
    ],
  },
  {
    key: "memory",
    names: [
      "factSearch",
      "factGet",
      "noteSearch",
      "noteGet",
      "writeFact",
      "writeFactCorrect",
      "writeNote",
    ],
  },
  {
    key: "task",
    names: ["taskList", "ruleList", "writeTask", "writeTaskComplete"],
  },
  {key: "proposal", names: ["proposeRuleChange", "proposeTaskComplete"]},
  {key: "weather", names: ["weatherCurrent"]},
] as const satisfies readonly {key: PiToolCategory; names: readonly string[]}[];

/** 工具名 → 所属分类键（`piToolMeta` 逐工具标注分类用）。 */
const CATEGORY_BY_TOOL_NAME: ReadonlyMap<string, PiToolCategory> = new Map(
  PI_TOOL_CATEGORIES.flatMap((category) =>
    category.names.map((name) => [name, category.key] as const),
  ),
);

/** 装载即自检：每个对话工具恰好归一类（不重不漏），与 `PI_TOOL_NAMES` 对齐。 */
function assertCategoriesCoverAllTools(): void {
  const counts = new Map<string, number>();
  for (const category of PI_TOOL_CATEGORIES) {
    for (const name of category.names) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const missing = PI_TOOL_NAMES.filter((name) => !counts.has(name));
  const duplicated = [...counts].filter(([, count]) => count > 1).map(([name]) => name);
  if (missing.length > 0 || duplicated.length > 0 || counts.size !== PI_TOOL_NAMES.length) {
    throw new Error(
      `PI_TOOL_CATEGORIES 与 PI_TOOL_NAMES 不一致：未归类 [${missing.join(", ")}]，` +
        `重复归类 [${duplicated.join(", ")}]，归类数 ${counts.size} ≠ 工具数 ${PI_TOOL_NAMES.length}`,
    );
  }
}
assertCategoriesCoverAllTools();
assertConfigRequirementsCoverAllTools();
assertEveryBuilderHasConfig();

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

/**
 * 共享底座 section（ADR-0096 D3）：只放与具体 agent 人设无关的通用口径。
 * 可用工具清单不写在这里——工具自带 description，且不同 agent 启用的子集不同；
 * 写死名字会与切换后的工具集矛盾。人设在会话的 instructions 里，由 SDK 在本
 * section 之后渲染（pi-durable types.d.ts:469）。
 */
export const SYSTEM_PROMPT = [
  "你是 microfeed 后台里的个人助手。可用工具由系统按各工具自身说明提供，以实际能调用到的为准；",
  "没有对应工具时如实说明做不到，不要假装已经做了。",
  "写数据的工具每次都会写审计日志，用户可在后台「审计日志」里逐条查看写了什么、必要时手工改回——",
  "所以只在确有长期价值时写，不要重复写同一条。",
  "改提醒规则只能走「提议」类工具：它们只生成待确认动作，不会立即生效；告诉用户去「规则待确认」确认。",
  "检索中文用短关键词（2-4 字），工具内部逐字分词做短语匹配；查卷章正文必须给 chapterId。",
  `凡是涉及时间——写任务的截止时间、定一次性提醒的时刻、理解「今天 / 明天 / 早上8点」——`,
  `都必须先调取当前时间工具拿到今天日期与 ${PI_TIMEZONE} 偏移，不要凭记忆猜日期。`,
  `落库时间一律存 UTC：${PI_TIMEZONE} 本地时间减 8 小时即 UTC（例：${PI_TIMEZONE} 2026-11-23 08:00 = UTC 2026-11-23 00:00）。`,
].join("\n");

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
 * 配置门控（ADR-0102 / ADR-0103 / ADR-0106）：算出「声明需要某配置但配置不可用」的工具名集合。
 *
 * 按配置敏感度分流（ADR-0103 D5 + 补充修订「headers 声明强度二分」；ADR-0106 起判定读
 * 三属性的布尔值，不再判「键存不存在」）：
 * - **`key: true` 严**：密文缺失或不可解 → 该工具名进集合（跳过注册）。
 * - **`key: false`**：完全不读 `api_key_cipher`，不参与解密，也不进键数恒等式。
 * - **`headers: "required"` 严**：缺密文或不可解 → 跳过（工具没这份配置跑不起来）。
 * - **`headers: "optional"` 宽在「缺」、严在「坏」**：没有密文 → **照常注册**（工具照常发
 *   请求，execute 拿到的 header 集合为空）；有密文但解不开（KEK 变了/密文坏）→ 跳过。
 *   只看「缺」不看「坏」会让配错的 header 静默变成空头，请求照发、只收到 401，故坏配置
 *   fail-closed。
 * - **`headers: false`**：完全不读 `headers_cipher`。
 * - **`url: true` 宽**：`base_url` 为空 → **不进集合**（工具照常注册，execute 读库回落
 *   代码默认值）；`base_url` 非空但非 https → 进集合（SSRF 红线，不回落）。
 * - **`url: false`**：完全不读 `base_url`，管理页填了也不生效。
 *
 * 与 provider 的 `assertProviderUsable` 抛错不同——装配语境下跳过单个工具、其余照常
 * 装配（一个工具配错不拖垮全部助手）。22 个工具全部三类为 false 时直接返回空集，零
 * 数据库查询、零行为变化。
 */
export async function resolveToolConfigs(
  db: PiDb,
  env: ProviderKeyEnv,
): Promise<{unusable: Set<string>; resolvedKeys: Record<string, string>}> {
  // 遍历前先筛掉三类全关的内部数据工具，只对真开了某一类的工具跑门控。
  const names = (Object.keys(PI_TOOL_CONFIG_REQUIREMENTS) as PiToolName[])
    .filter((name) => hasExternalToolConfig(PI_TOOL_CONFIG_REQUIREMENTS[name]));
  if (names.length === 0) return {unusable: new Set(), resolvedKeys: {}};
  const unusable = new Set<string>();
  // ADR-0105 D1：key 只解密一次，明文保留注入 context。坏密文的明文不进这里。
  const resolvedKeys: Record<string, string> = {};
  await Promise.all(names.map(async (name) => {
    const req = PI_TOOL_CONFIG_REQUIREMENTS[name];
    // key 严：缺密文 / 解密失败 → 跳过；成功 → 明文先存局部，全部校验通过后再留存。
    let plaintext: string | null = null;
    if (req.key) {
      const cipher = await readToolKeyCipher(db, name);
      if (cipher === null || cipher === "") {
        unusable.add(name);
        return;
      }
      try {
        plaintext = await decryptProviderKey(env, cipher);
      } catch {
        unusable.add(name);
        return;
      }
    }
    // headers：`"required"` 缺或坏 → 跳过；`"optional"` 缺 → 照常，坏 → 跳过。
    // 注意此处只在「判定要跳过」时 return——早退会顺带跳过后面的 url 校验。
    if (req.headers !== false) {
      const cipher = await readToolHeadersCipher(db, name);
      const missing = cipher === null || cipher === "";
      if (missing) {
        if (req.headers === "required") {
          unusable.add(name);
          return;
        }
      } else {
        try {
          // 密文是 `{header名: 单值密文}` JSON，逐值解密验证（任一失败即视为不可解）。
          await decryptToolHeaders(env, cipher);
        } catch {
          unusable.add(name);
          return;
        }
      }
    }
    // url 宽：空 → 照常注册（工具内回落默认）；非空但非 https → 跳过（SSRF 红线）。
    if (req.url) {
      const url = await readToolBaseUrl(db, name);
      if (url !== null && url !== "" && !isSafePiProviderUrl(url)) {
        unusable.add(name);
      }
    }
    // 明文只在 key / headers / url 三类校验全过之后留存：headers 缺坏或 url 非 https 的
    // 工具不注册，明文若留下就是幽灵键，破坏 |resolvedKeys| = K − B − D。
    if (plaintext !== null && !unusable.has(name)) resolvedKeys[name] = plaintext;
  }));
  return {unusable, resolvedKeys};
}

/**
 * 装配 22 个对话工具 + 1 段 system prompt 到 registry。
 *
 * `ownerUserId` 由 DO 在首次 RPC 时传入并固化进闭包；同一 DO 实例上二次传入不同账号
 * 由 `PiAssistant.claimOwner()` 拒掉，工具层只负责「拿到的账号就是唯一账号」。
 *
 * **两道装配前过滤**：
 * 1. 全局启停（2026-11-26 拍板）：读 `pi_tool_registry` 禁用名单，禁用工具不装进
 *    registry。`timeNow` 强制保留——底座 `SYSTEM_PROMPT` 把时间口径锚在它上。库无行时
 *    禁用集为空 = 全部启用。
 * 2. 配置门控（ADR-0102 / ADR-0103 / ADR-0106）：按三属性布尔值分流——`key: true` 缺或坏
 *    → 跳过；`headers: "required"` 缺或坏、`"optional"` 缺照常·坏跳过；`url: true` 空 →
 *    照常（工具内回落 `ENDPOINT`）、非 https → 跳过；三属性为 `false` 的那类完全不读库。
 *    当前只有天气工具开了 url + optional headers，两者默认都空 → 照常注册、回落
 *    Open-Meteo、不发自定义头；其余 21 个三类全关 → 不查库。
 */
export async function installPiTools(
  registry: Registry,
  db: PiDb,
  ownerUserId: string,
  env: ProviderKeyEnv,
): Promise<void> {
  if (ownerUserId.trim() === "") throw new AppError(PI_ERRORS.invalidInput, 400);
  // ADR-0100：底座人设读库（管理员在线维护），库无行时回落代码常量 SYSTEM_PROMPT。
  // 读一次存进闭包，section 回调仍是同步返回字符串。
  const basePersona = (await getBasePersona(db)) ?? SYSTEM_PROMPT;
  // 过滤 1：全局启停（空集 = 全启用）。
  const disabled = await getDisabledToolNames(db);
  // 过滤 2：配置门控（key/header 缺坏跳过、url 非 https 跳过；url 空不跳过）。
  // ADR-0105 D1：key 在这里解密一次，明文随 resolvedKeys 注入 context。
  const {unusable: unusableTools, resolvedKeys: allResolvedKeys} =
    await resolveToolConfigs(db, env);
  // 是否真会被注册到 registry 的唯一判定：timeNow 强制保留，其余按禁用位 + 配置门控剔。
  // 明文只留「真会注册」的工具——否则禁用或不可用的工具明文留 context 里就是幽灵键。
  const isRegistered = (name: string): boolean =>
    (name === TIME_NOW_TOOL_NAME || !disabled.has(name)) && !unusableTools.has(name);
  const resolvedKeys: Record<string, string> = {};
  for (const [name, key] of Object.entries(allResolvedKeys)) {
    if (isRegistered(name)) resolvedKeys[name] = key;
  }
  // 恒等式断言（ADR-0105 D1「写死，必须有断言」）：K = 把 key 声明为 true 的工具数、
  // B = 其中配置不可用、D = 其中不注册的，注入键数必须等于 K − B − D。任一处漏剔除都在
  // 装配期抛错，不静默放过。
  const keyToolNames = (Object.keys(PI_TOOL_CONFIG_REQUIREMENTS) as PiToolName[])
    .filter((name) => PI_TOOL_CONFIG_REQUIREMENTS[name].key);
  const expectedKeys = keyToolNames.filter((name) => isRegistered(name)).length;
  const actualKeys = Object.keys(resolvedKeys).length;
  if (actualKeys !== expectedKeys) {
    throw new Error(
      `resolvedKeys 恒等式不成立：注入 ${actualKeys} 键，期望 ${expectedKeys} 键` +
        `（声明 key 的工具 ${keyToolNames.length} 个）`,
    );
  }
  // env 进 context（ADR-0103）：execute 读自定义 header 时按需解密，密钥来自 KEK。
  // resolvedKeys 只含「已解密、未跳过、未禁用」的工具；当前 0 工具把 key 声明为 true → 0 键。
  const context: PiToolContext = {db, ownerUserId, env, resolvedKeys};
  const tools = buildConversationTools(context).filter((tool) => isRegistered(tool.name));
  // 执行器路径约束（ADR-0105 D5）：executorToolset 不读本装配、0 处注入 resolvedKeys，
  // 故 key 声明仅限对话独占工具；给共享工具声明 key 需同步改执行器装配。
  registry.install(defineExtension({
    name: PI_TOOL_EXTENSION,
    tools,
    sections: [section("pi-system", () => basePersona)],
  }));
}

/** 底座时间口径根基的工具名（真源在 shared/Pi.ts 的 `PI_TIME_TOOL_NAME`）。 */
const TIME_NOW_TOOL_NAME = PI_TIME_TOOL_NAME;

/**
 * 构建全量 22 个对话工具（未过滤）。唯一来源是 {@link CONVERSATION_BUILDERS}——
 * 装配（`installPiTools`）、元数据导出（`piToolMeta`）与配置派生共用这一份，加工具只改两处
 * （`PI_TOOL_NAMES` + `CONVERSATION_BUILDERS`），不再各写一遍工具清单。
 */
function buildConversationTools(context: PiToolContext) {
  return Object.values(CONVERSATION_BUILDERS).map((builder) => builder(context));
}

/** 管理页展示用的工具元数据：name + description + 分类 + 是否与执行器共享。description 跟代码走（不落库）。 */
export interface PiToolMeta {
  readonly name: string;
  readonly description: string;
  readonly category: PiToolCategory;
  /**
   * 该对话工具是否也在执行器白名单里（`PI_EXECUTOR_TOOL_NAMES ∩ PI_TOOL_NAMES`）。
   * 执行器 `executorToolset` 不读禁用名单，禁用共享工具只让对话助手见不到、不影响 cron
   * 自动执行——管理页靠这个标志提示超管，避免误以为禁了就全站生效。真源是两份名单的
   * 交集（同文件已自检），不硬编码第二份名字。
   */
  readonly sharedWithExecutor: boolean;
}

/** 与执行器共享的对话工具名集合（`PI_EXECUTOR_TOOL_NAMES ∩ PI_TOOL_NAMES`）。 */
const SHARED_WITH_EXECUTOR: ReadonlySet<string> = new Set(
  PI_EXECUTOR_TOOL_NAMES.filter((name) => (PI_TOOL_NAMES as readonly string[]).includes(name)),
);

/**
 * 导出 22 个对话工具的 name + description，供 `pi/tools` 管理页展示。
 *
 * 用 dummy context 逐个调 builder——builder 定义期只闭包捕获 `db`、**不触库**（首查在
 * `execute()` 里），所以传空壳 context 取元数据是安全的。这样 name/description 直接从
 * builder 真源流出，无需在管理页硬编码第二份名单造成双真源分叉。
 *
 * 与装配无关，纯粹读元数据，不读 `pi_tool_registry`（启停位由 handler 层 join 进去）。
 */
export function piToolMeta(): PiToolMeta[] {
  // env 传空 KEK：元数据路径只取 name/description，builder 不碰它。
  const dummyContext: PiToolContext = {
    db: {} as PiDb,
    ownerUserId: "",
    env: {UPLOAD_SIGNING_KEY: ""},
    resolvedKeys: {}, // 定义期不读 context；22 个 builder 的 execute 外无读取点。
  };
  return buildConversationTools(dummyContext).map((tool) => ({
    name: tool.name,
    description: tool.description,
    // 分类从 PI_TOOL_CATEGORIES 派生（同文件已自检不重不漏），查表必命中。
    category: CATEGORY_BY_TOOL_NAME.get(tool.name) as PiToolCategory,
    sharedWithExecutor: SHARED_WITH_EXECUTOR.has(tool.name),
  }));
}
