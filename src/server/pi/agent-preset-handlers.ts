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
import type {PiAgentPreset} from "@/shared/Pi";
import {
  piAgentPresetCreateSchema,
  piAgentPresetToggleSchema,
  piAgentPresetUpdateSchema,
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
import {PI_ERRORS} from "./errors";
import type {PiDb} from "./types";
import {PI_EXECUTOR_TOOL_NAMES, PI_TOOL_NAMES} from "./tools/registry";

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
 * 管理页列表（ADR-0099）：全部是库内真实行，含默认助手行（`default_key='default'`）。
 * 默认行与普通行的差别只在「不能停用、不能删除」，人设与工具照常可改。
 */
export async function listAgentPresetsHandler(db: PiDb) {
  const entries = await listAgentPresets(db);
  return {
    entries,
    availableTools: [...ALLOWED_TOOL_NAMES],
  };
}

/**
 * 对话页 agent 下拉（ADR-0097）：只返 `{id, name, description}` + 全局默认的 id/name。
 *
 * 与 {@link listAgentPresetsHandler} 分开：那份带人设与 22 个工具名，只有
 * `content:pi-agents:read` 能读；本份守 `content:pi-chat:read`，编辑角色可用。
 * `defaultPreset` 只给 id 与 name，用于把下拉首项标成「默认助手 · <名称>」。
 */
export async function listAgentOptionsHandler(db: PiDb) {
  const [entries, defaultPreset] = await Promise.all([
    listAgentOptions(db),
    getDefaultAgentPreset(db),
  ]);
  return {
    entries,
    defaultPreset: defaultPreset ? {id: defaultPreset.id, name: defaultPreset.name} : null,
  };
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
