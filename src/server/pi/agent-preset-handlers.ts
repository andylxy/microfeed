/**
 * agent 预设的 handler 层（ADR-0096）：Zod 形状 → 白名单 → AppError → store。
 *
 * 工具名白名单必须在这里做：`PI_TOOL_NAMES` 是 server 层真源，shared 的 Zod
 * schema 不能向下依赖它。传已退役工具名（如 ADR-0091 删的判据工具）直接 400，
 * 不让坏数据进库——否则到了 configure() 阶段会被映射成空数组，工具全失。
 */

import {AppError} from "@/shared/errors";
import {
  piAgentPresetCreateSchema,
  piAgentPresetToggleSchema,
  piAgentPresetUpdateSchema,
} from "@/shared/Pi";

import {
  createAgentPreset,
  deleteAgentPreset,
  getAgentPreset,
  listAgentOptions,
  listAgentPresets,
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

/** 列表响应带可用工具名，前端勾选框用它渲染，不复制一份名单（server 名单是唯一真源）。 */
export async function listAgentPresetsHandler(db: PiDb) {
  return {
    entries: await listAgentPresets(db),
    availableTools: [...ALLOWED_TOOL_NAMES],
  };
}

/**
 * 对话页 agent 下拉（ADR-0097）：只返 `{id, name, description}`。
 *
 * 与 {@link listAgentPresetsHandler} 分开：那份带人设与 22 个工具名，只有
 * `content:pi-agents:read` 能读；本份守 `content:pi-chat:read`，编辑角色可用。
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
  const updated = await toggleAgentPreset(db, id, parsed.data.enabled);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

export async function deleteAgentPresetHandler(
  db: PiDb,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const deleted = await deleteAgentPreset(db, id);
  if (!deleted) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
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
