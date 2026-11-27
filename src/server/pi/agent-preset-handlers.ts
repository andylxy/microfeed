/**
 * agent 预设的 handler 层（ADR-0096；ADR-0098 加默认指针与首提交解析；
 * ADR-0099 默认助手改为一条可编辑的真实行）。
 *
 * 两件必须在 handler 做的事：
 * 1. 工具名白名单：`PI_TOOL_NAMES` 是 server 层真源，shared 的 Zod schema 不能向下
 *    依赖它。传已退役工具名（如 ADR-0091 删的判据工具）直接 400，不让坏数据进库——
 *    否则到了 configure() 阶段会被映射成空数组，工具全失。
 * 2. 默认行的守卫：当前默认行可以编辑人设与工具，但不能停用、不能删除；
 *    设为默认要求目标行已启用。
 */

import {AppError} from "@/shared/errors";
import {PI_TIME_TOOL_NAME, type PiAgentPreset, type PiToolCategory} from "@/shared/Pi";
import {
  piAgentPresetCreateSchema,
  piAgentPresetToggleSchema,
  piAgentPresetUpdateSchema,
  piBasePersonaUpdateSchema,
  piToolToggleSchema,
} from "@/shared/Pi";

import {readAgentIdentity} from "./agent-switch";
import {
  createAgentPreset,
  deleteAgentPreset,
  getAgentPreset,
  getDefaultAgentPreset,
  listAgentOptions,
  listAgentPresets,
  setDefaultAgentPreset,
  toggleAgentPreset,
  updateAgentPreset,
} from "./agent-preset-store";
import {getBasePersona, updateBasePersona} from "./base-persona-store";
import {PI_ERRORS} from "./errors";
import type {PiDb} from "./types";
import {
  getDisabledToolNames,
  listToolRegistry,
  setToolEnabled,
} from "./tool-registry-store";
import {
  PI_EXECUTOR_TOOL_NAMES,
  PI_TOOL_CATEGORIES,
  PI_TOOL_NAMES,
  SYSTEM_PROMPT,
  piToolMeta,
} from "./tools/registry";

/** 22 个唯一工具名 = 对话 21 ∪ 执行器 5 去重 4；名单只在这里合一次。 */
const ALLOWED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...PI_TOOL_NAMES,
  ...PI_EXECUTOR_TOOL_NAMES,
]);

function assertToolNames(toolNames: readonly string[]): void {
  if (new Set(toolNames).size !== toolNames.length) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  for (const name of toolNames) {
    if (!ALLOWED_TOOL_NAMES.has(name)) {
      throw new AppError(PI_ERRORS.invalidInput, 400);
    }
  }
}

/**
 * 管理页展示用的「可用工具」条目：从 `piToolMeta` 现算的元数据 + 全局启用位合并而成。
 * 与 tools 页 {@link listPiToolsHandler} 共用同一真源（`piToolMeta` + `pi_tool_registry`），
 * 保证两页永远同一口径；差别仅在 agents 页过滤掉禁用项、tools 页保留全部供超管重新启用。
 */
export interface PiAvailableTool {
  name: string;
  description: string;
  category: PiToolCategory;
}

/**
 * 可读工具元数据 `piToolMeta()` + 启停位合并的公共实现。
 *
 * 只下发 `enabled=true` 的工具：全局启用关闭后任何 agent 都见不到，故未启用的工具既不出现在
 * tools 页管理列表的「可选」集合，也不出现在 agents 页编辑弹窗的勾选集合（用户拍板）。
 * 分类与规范顺序都从 `PI_TOOL_CATEGORIES` 派生；`writeTaskUpdate` 只在执行器白名单、
 * 不在 `piToolMeta`（对话 21），自然不会出现在任何管理界面。
 */
async function listAvailableTools(db: PiDb): Promise<{
  tools: PiAvailableTool[];
  categoryOrder: PiToolCategory[];
}> {
  const [meta, disabled] = await Promise.all([
    Promise.resolve(piToolMeta()),
    getDisabledToolNames(db),
  ]);
  return {
    tools: meta
      .filter((tool) => !disabled.has(tool.name))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        category: tool.category,
      })),
    categoryOrder: PI_TOOL_CATEGORIES.map((category) => category.key),
  };
}

/**
 * 管理页列表（ADR-0099）：全部是库内真实行，含默认助手行（`default_key='default'`）。
 * 默认行与普通行的差别只在「不能停用、不能删除」，人设与工具照常可改。
 *
 * 底座人设不在此下发：拆独立页后由 {@link getBasePersonaHandler} 专供 `pi/base-persona`
 * 页读取，agents 页只管每条预设 CRUD，职责分离。
 *
 * `availableTools` 是「新建/编辑预设时可勾选的对话工具」，按用户 2026-11-26 拍板等于
 * tools 页全局启用的工具（含分类），不是写入校验白名单 `ALLOWED_TOOL_NAMES`——后者含
 * 执行器专用名，若下发会让用户勾到切 agent 即 400 的 `writeTaskUpdate`。
 */
export async function listAgentPresetsHandler(db: PiDb) {
  const [entries, available] = await Promise.all([
    listAgentPresets(db),
    listAvailableTools(db),
  ]);
  return {
    entries,
    availableTools: available.tools,
    categoryOrder: available.categoryOrder,
  };
}

/**
 * 保存共享底座人设（ADR-0100）：UPSERT 单行 `pi_agent_base_persona`。
 *
 * 空串合法 = 管理员主动清空底座（此后所有 agent 只用各自附加段）。写入后下一次
 * `installPiTools` 装配即读新值，无需重新部署。
 */
export async function updateBasePersonaHandler(
  db: PiDb,
  body: unknown,
): Promise<void> {
  const parsed = piBasePersonaUpdateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  await updateBasePersona(db, parsed.data.instructions);
}

/**
 * 底座页独立读：返回当前生效底座，供 `pi/base-persona` 页加载。
 *
 * 回落规则与运行时注入一致（库值优先、`?? SYSTEM_PROMPT`，见 ADR-0100 D2）。拆页后
 * 底座管理自成页面，不再借 agents 列表顺带取底座，故单开这一只读 handler，由
 * `GET /ajax/pi/base-persona`（守 content:pi-agents:read，仅超管）调用。
 * 返回形态 `{basePrompt}`，与保存端点的 `{ok}` 区分。
 */
export async function getBasePersonaHandler(db: PiDb) {
  const basePrompt = (await getBasePersona(db)) ?? SYSTEM_PROMPT;
  return {basePrompt};
}

/**
 * 工具管理页列表（用户 2026-11-26 全局启用 + 分组树按分类加载）：21 个对话工具的
 * name + description + category + 启停位 + 是否与执行器共享。
 *
 * name/description/category/sharedWithExecutor 从 builder 现算（`piToolMeta`，定义期不触库；
 * category 由 `PI_TOOL_CATEGORIES` 派生，sharedWithExecutor 由两份名单交集派生），启停位从
 * `pi_tool_registry` 读（库无行的工具默认启用）。两份按 name 合并成一份下发，管理页不必自己
 * join。只含对话 21 个——执行器 5 个不纳入（分叉②拍板：cron 最小权限路径不动）。
 *
 * `categoryOrder` 是分类的规范顺序（直接取 `PI_TOOL_CATEGORIES` 的 key 序），让前端树按
 * 真源顺序排，与 entries 的行到达顺序无关。
 */
export async function listPiToolsHandler(db: PiDb) {
  const [meta, rows] = await Promise.all([
    Promise.resolve(piToolMeta()),
    listToolRegistry(db),
  ]);
  const enabledByName = new Map(rows.map((row) => [row.name, row.enabled]));
  return {
    categoryOrder: PI_TOOL_CATEGORIES.map((category) => category.key),
    entries: meta.map((tool) => ({
      name: tool.name,
      description: tool.description,
      category: tool.category,
      // 库无行 = 从未切换过 = 默认启用，与装配过滤的回落口径一致。
      enabled: enabledByName.get(tool.name) ?? true,
      sharedWithExecutor: tool.sharedWithExecutor,
    })),
  };
}

/**
 * 切换工具全局启用（用户 2026-11-26）：写 `pi_tool_registry` 启用位，下一次
 * `installPiTools` 装配即生效（新建 DO 实例），免部署。
 *
 * `timeNow` 拒禁（分叉③拍板）：共享底座 `SYSTEM_PROMPT` 把时间口径锚在它上，禁了会让
 * 底座文本「必须先调时间工具」自相矛盾，故锁定常开。`assertToolNames` 那套 22 名单校验
 * 不管这里——本端点只认对话 21 个，传执行器专用名（如 writeTaskUpdate）或未知名一律 400。
 */
export async function togglePiToolHandler(
  db: PiDb,
  name: string,
  body: unknown,
): Promise<void> {
  if (!name) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piToolToggleSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  if (name === PI_TIME_TOOL_NAME && !parsed.data.enabled) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const known = new Set<string>(PI_TOOL_NAMES);
  if (!known.has(name)) throw new AppError(PI_ERRORS.invalidInput, 400);
  await setToolEnabled(db, name, parsed.data.enabled);
}

/**
 * 对话页 agent 下拉（ADR-0097）：只返 `{id, name, description}`。
 *
 * 与 {@link listAgentPresetsHandler} 分开：那份带人设与 22 个工具名，只有
 * `content:pi-agents:read` 能读；本份守 `content:pi-chat:read`，编辑角色可用。
 * 列表不含默认行（ADR-0099）——它由下拉首项「默认助手」代表。
 */
export async function listAgentOptionsHandler(db: PiDb) {
  return {entries: await listAgentOptions(db)};
}

export async function createAgentPresetHandler(
  db: PiDb,
  body: unknown,
) {
  const parsed = piAgentPresetCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  assertToolNames(parsed.data.toolNames);
  return createAgentPreset(db, {
    name: parsed.data.name,
    description: parsed.data.description ?? "",
    instructions: parsed.data.instructions,
    toolNames: parsed.data.toolNames,
    enabled: parsed.data.enabled ?? true,
  });
}

export async function updateAgentPresetHandler(
  db: PiDb,
  id: string,
  body: unknown,
) {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piAgentPresetUpdateSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  if (parsed.data.toolNames) assertToolNames(parsed.data.toolNames);
  const updated = await updateAgentPreset(db, id, {
    name: parsed.data.name,
    description: parsed.data.description,
    instructions: parsed.data.instructions,
    toolNames: parsed.data.toolNames,
    enabled: parsed.data.enabled,
  });
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

export async function toggleAgentPresetHandler(
  db: PiDb,
  id: string,
  body: unknown,
) {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piAgentPresetToggleSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  const current = await getAgentPreset(db, id);
  if (!current) throw new AppError(PI_ERRORS.notFound, 404);
  // 停用默认行会让「默认助手」指向一条不可用的预设，要求先把默认换到别处。
  if (current.isDefault && !parsed.data.enabled) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const updated = await toggleAgentPreset(db, id, parsed.data.enabled);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

export async function deleteAgentPresetHandler(
  db: PiDb,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const current = await getAgentPreset(db, id);
  if (!current) throw new AppError(PI_ERRORS.notFound, 404);
  // 删默认会让新会话的默认身份无提示地消失，先把默认换到别处。
  if (current.isDefault) throw new AppError(PI_ERRORS.invalidInput, 400);
  const deleted = await deleteAgentPreset(db, id);
  if (!deleted) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}

/** 设为全局默认（ADR-0098 D2）：目标必须存在且已启用。 */
export async function setDefaultAgentPresetHandler(
  db: PiDb,
  id: string,
): Promise<PiAgentPreset> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const target = await getAgentPreset(db, id);
  if (!target) throw new AppError(PI_ERRORS.notFound, 404);
  if (!target.enabled) throw new AppError(PI_ERRORS.invalidInput, 400);
  const updated = await setDefaultAgentPreset(db, id);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

/** 供切换端点读配置；空 id / 不存在的预设都 fast-fail。 */
export async function requireAgentPreset(
  db: PiDb,
  id: string,
) {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const preset = await getAgentPreset(db, id);
  if (!preset) throw new AppError(PI_ERRORS.notFound, 404);
  if (!preset.enabled) throw new AppError(PI_ERRORS.invalidInput, 400);
  return preset;
}

/** DO 侧的 `setAgent` 形状；只声明本模块用到的签名，不依赖 workers 类型。 */
export interface AgentSetter {
  setAgent(ownerUserId: string, sessionId: string, preset: PiAgentPreset): Promise<void>;
}

/**
 * 新建会话首条消息前套全局默认（ADR-0098 D4）。
 *
 * 调用方已确认 `pi_session.last_operation_id` 为空；这里再查一次身份记录：
 * 切过 agent 的会话直接返回，不覆盖用户的选择。没有默认预设时什么都不做，
 * 会话继续用代码内置默认（底座 + 全量工具）。
 */
export async function applyDefaultAgentIfNeeded(
  db: PiDb,
  ownerUserId: string,
  sessionId: string,
  stub: AgentSetter,
): Promise<void> {
  const identity = await readAgentIdentity(db, ownerUserId, sessionId);
  if (identity) return;
  const preset = await getDefaultAgentPreset(db);
  if (!preset || !preset.enabled) return;
  await stub.setAgent(ownerUserId, sessionId, preset);
}
