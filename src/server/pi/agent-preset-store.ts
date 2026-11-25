/**
 * 全站共享的 agent 预设存储层（ADR-0096；ADR-0099 让默认助手也落成一条真实行）。
 *
 * 预设是配置数据：不带 owner_user_id，全站一份，只有超管能写；普通用户
 * 在对话页选用，会话侧存配置快照（pi.agent 文档），不回读本表，所以软删
 * 不产生悬垂引用。工具名白名单在 handler 层校验（名单在 server 层，shared
 * 不能向下依赖），本文件只负责读写与行形状还原。
 *
 * `tool_scope`：'all' = 忽略 `tool_names`，取 registry 当前全量名单（默认助手行）；
 * 'custom' = 用 `tool_names` 的显式数组，含 `'[]'` 零工具。见 ADR-0099。
 */

import {AppError} from "@/shared/errors";
import {randomShortUUID} from "@/shared/StringUtils";
import type {PiAgentOption, PiAgentPreset} from "@/shared/Pi";

import {PI_ERRORS} from "./errors";
import {nowIso} from "./store";
import {PI_TOOL_NAMES} from "./tools/registry";
import type {PiDb} from "./types";

/** 管理页列表：所有未软删的行，默认行置顶、启用行优先，再按名称排序。 */
export async function listAgentPresets(db: PiDb): Promise<PiAgentPreset[]> {
  const result = await db.prepare(
    "SELECT id, name, description, instructions, tool_names, tool_scope, default_key, enabled, " +
      "created_at, updated_at " +
      "FROM pi_agent_preset WHERE deleted_at IS NULL " +
      "ORDER BY (default_key IS NOT NULL) DESC, enabled DESC, name ASC",
  ).all();
  return result.results.map(toPreset);
}

/**
 * 全局默认预设（ADR-0098）：`default_key = 'default'` 走唯一索引等值点查，扫 1 行。
 *
 * 软删行按「无默认」处理（写入侧已禁止删默认行，这里是读侧兜底）。
 */
export async function getDefaultAgentPreset(db: PiDb): Promise<PiAgentPreset | null> {
  const row = await db.prepare(
    "SELECT id, name, description, instructions, tool_names, tool_scope, default_key, enabled, " +
      "created_at, updated_at " +
      "FROM pi_agent_preset WHERE default_key = 'default' AND deleted_at IS NULL",
  ).first();
  return row ? toPreset(row) : null;
}

/**
 * 把某条预设设为全局默认（ADR-0098 D2）。
 *
 * 两条 UPDATE 放进同一个 `db.batch`：先清旧默认再置新默认，单批事务，绝不会同时存在
 * 两条 `default_key = 'default'`（唯一索引是第二道闸）。行不存在返回 null，停用行由
 * handler 拦（store 只负责数据形态）。
 */
export async function setDefaultAgentPreset(
  db: PiDb,
  id: string,
): Promise<PiAgentPreset | null> {
  const current = await getAgentPreset(db, id);
  if (!current) return null;
  await db.batch([
    db.prepare(
      "UPDATE pi_agent_preset SET default_key = NULL WHERE default_key = 'default' AND id <> ?",
    ).bind(id),
    db.prepare(
      "UPDATE pi_agent_preset SET default_key = 'default', updated_at = ? " +
        "WHERE id = ? AND deleted_at IS NULL",
    ).bind(nowIso(), id),
  ]);
  return getAgentPreset(db, id);
}

/**
 * 对话页下拉的窄查询（ADR-0097）：SELECT 里不出现 `instructions` / `tool_names`，
 * 人设与工具清单从存储层就不出库，持有 `content:pi-chat:read` 的编辑角色读不到。
 *
 * 只取启用、未删、非默认的行（ADR-0099）：默认行由下拉首项「默认助手」代表，
 * 再列一次会出现两个同名选项。想用默认助手的配置，选首项即可。
 */
export async function listAgentOptions(db: PiDb): Promise<PiAgentOption[]> {
  const result = await db.prepare(
    "SELECT id, name, description FROM pi_agent_preset " +
      "WHERE deleted_at IS NULL AND enabled = 1 AND default_key IS NULL ORDER BY name ASC",
  ).all();
  return result.results.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
  }));
}

export async function getAgentPreset(
  db: PiDb,
  id: string,
): Promise<PiAgentPreset | null> {
  const row = await db.prepare(
    "SELECT id, name, description, instructions, tool_names, tool_scope, default_key, enabled, " +
      "created_at, updated_at " +
      "FROM pi_agent_preset WHERE id = ? AND deleted_at IS NULL",
  ).bind(id).first();
  return row ? toPreset(row) : null;
}

export interface AgentPresetInput {
  name: string;
  description: string;
  instructions: string;
  toolNames: string[];
  enabled: boolean;
}

export async function createAgentPreset(
  db: PiDb,
  input: AgentPresetInput,
): Promise<PiAgentPreset> {
  const id = randomShortUUID();
  const now = nowIso();
  await db.prepare(
    "INSERT INTO pi_agent_preset " +
      "(id, name, description, instructions, tool_names, tool_scope, enabled, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, 'custom', ?, ?, ?)",
  ).bind(
    id, input.name, input.description, input.instructions,
    JSON.stringify(input.toolNames), input.enabled ? 1 : 0, now, now,
  ).run();
  const created = await getAgentPreset(db, id);
  if (!created) throw new Error("agent preset insert returned no row");
  return created;
}

/** 逐字段更新：只写传进来的字段，避免把未改的字段覆盖成空。 */
export async function updateAgentPreset(
  db: PiDb,
  id: string,
  patch: Partial<AgentPresetInput>,
): Promise<PiAgentPreset | null> {
  const current = await getAgentPreset(db, id);
  if (!current) return null;
  const name = patch.name ?? current.name;
  const description = patch.description ?? current.description;
  const instructions = patch.instructions ?? current.instructions;
  const enabled = patch.enabled ?? current.enabled;
  const now = nowIso();
  // 未传 toolNames 就不碰工具列：默认助手行是 tool_scope='all'（跟随全量名单），
  // 只改名字时若顺手写回 current.toolNames 会把它降级成一份快照，此后新增工具
  // 它就拿不到了（ADR-0099）。
  if (patch.toolNames === undefined) {
    await db.prepare(
      "UPDATE pi_agent_preset SET name = ?, description = ?, instructions = ?, " +
        "enabled = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
    ).bind(name, description, instructions, enabled ? 1 : 0, now, id).run();
  } else {
    // 一旦显式提交工具清单，作用域就切成 custom——管理员看到的就是库里存的那份。
    await db.prepare(
      "UPDATE pi_agent_preset SET name = ?, description = ?, instructions = ?, " +
        "tool_names = ?, tool_scope = 'custom', enabled = ?, updated_at = ? " +
        "WHERE id = ? AND deleted_at IS NULL",
    ).bind(
      name, description, instructions, JSON.stringify(patch.toolNames),
      enabled ? 1 : 0, now, id,
    ).run();
  }
  return getAgentPreset(db, id);
}

export async function toggleAgentPreset(
  db: PiDb,
  id: string,
  enabled: boolean,
): Promise<PiAgentPreset | null> {
  const current = await getAgentPreset(db, id);
  if (!current) return null;
  await db.prepare(
    "UPDATE pi_agent_preset SET enabled = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
  ).bind(enabled ? 1 : 0, nowIso(), id).run();
  return getAgentPreset(db, id);
}

/** 软删：会话侧是快照，删预设不影响已切到它的会话。 */
export async function deleteAgentPreset(db: PiDb, id: string): Promise<boolean> {
  const result = await db.prepare(
    "UPDATE pi_agent_preset SET deleted_at = ?, updated_at = ? " +
      "WHERE id = ? AND deleted_at IS NULL",
  ).bind(nowIso(), nowIso(), id).run();
  return (result.meta?.changes ?? 0) > 0;
}

function toPreset(row: Record<string, unknown>): PiAgentPreset {
  // 'all' 忽略库里的 tool_names，直接取 registry 当前全量名单（ADR-0099）：
  // 新增工具时默认助手自动获得，工具名真源仍只在 registry 一处。
  const toolNames = String(row.tool_scope ?? "custom") === "all"
    ? [...PI_TOOL_NAMES]
    : parseToolNames(row.tool_names);
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    instructions: String(row.instructions ?? ""),
    toolNames,
    enabled: Number(row.enabled) === 1,
    isDefault: String(row.default_key ?? "") === "default",
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function parseToolNames(value: unknown): string[] {
  if (typeof value !== "string" || value === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    // 脏 JSON 就地抛，不静默回落空工具集——那会让「工具全失」看起来像正常配置。
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  return parsed;
}
