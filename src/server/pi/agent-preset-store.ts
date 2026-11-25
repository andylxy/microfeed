/**
 * 全站共享的 agent 预设存储层（ADR-0096）。
 *
 * 预设是配置数据：不带 owner_user_id，全站一份，只有超管能写；普通用户
 * 在对话页选用，会话侧存配置快照（pi.agent 文档），不回读本表，所以软删
 * 不产生悬垂引用。工具名白名单在 handler 层校验（名单在 server 层，shared
 * 不能向下依赖），本文件只负责读写与行形状还原。
 */

import {AppError} from "@/shared/errors";
import {randomShortUUID} from "@/shared/StringUtils";
import type {PiAgentOption, PiAgentPreset} from "@/shared/Pi";

import {PI_ERRORS} from "./errors";
import {nowIso} from "./store";
import type {PiDb} from "./types";

/** 列表只取启用且未删的行；全站数据量小（超管手工配），按名称排序走复合索引。 */
export async function listAgentPresets(db: PiDb): Promise<PiAgentPreset[]> {
  const result = await db.prepare(
    "SELECT id, name, description, instructions, tool_names, default_key, enabled, " +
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
    "SELECT id, name, description, instructions, tool_names, default_key, enabled, " +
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
 * 只取启用且未删（下拉只该看到可用项），按名称排序与全量列表一致。
 */
export async function listAgentOptions(db: PiDb): Promise<PiAgentOption[]> {
  const result = await db.prepare(
    "SELECT id, name, description FROM pi_agent_preset " +
      "WHERE deleted_at IS NULL AND enabled = 1 ORDER BY name ASC",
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
    "SELECT id, name, description, instructions, tool_names, default_key, enabled, " +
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
      "(id, name, description, instructions, tool_names, enabled, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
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
  const next = {
    name: patch.name ?? current.name,
    description: patch.description ?? current.description,
    instructions: patch.instructions ?? current.instructions,
    toolNames: patch.toolNames ?? current.toolNames,
    enabled: patch.enabled ?? current.enabled,
  };
  await db.prepare(
    "UPDATE pi_agent_preset SET name = ?, description = ?, instructions = ?, " +
      "tool_names = ?, enabled = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
  ).bind(
    next.name, next.description, next.instructions,
    JSON.stringify(next.toolNames), next.enabled ? 1 : 0, nowIso(), id,
  ).run();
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
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    instructions: String(row.instructions ?? ""),
    toolNames: parseToolNames(row.tool_names),
    enabled: Number(row.enabled) === 1,
    isDefault: String(row.default_key ?? "") === "default",
    builtin: false,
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
