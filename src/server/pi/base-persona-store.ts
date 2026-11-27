/**
 * Pi 共享底座人设存储层（ADR-0100）。
 *
 * 单行配置表 `pi_agent_base_persona`（id 固定 `'base'`），存全站所有 agent 都叠加的
 * 底座人设文本。库无行时由调用方回落 `SYSTEM_PROMPT` 常量——本文件不 import registry，
 * 保持 registry → 本文件的单向依赖，避免 ESM 循环。
 *
 * 写权限在 handler 层按 `content:pi-agents:manage` 守卫，本文件只负责读写。
 */

import {nowIso} from "./store";
import type {PiDb} from "./types";

/**
 * 读底座人设。库有行时返回其文本（**含空串**，表示管理员主动清空底座）；
 * 无行时返回 null，由调用方决定回落值。
 */
export async function getBasePersona(db: PiDb): Promise<string | null> {
  const row = await db.prepare(
    "SELECT instructions FROM pi_agent_base_persona WHERE id = 'base'",
  ).first();
  return row ? String(row.instructions) : null;
}

/**
 * 保存底座人设。UPSERT 单行（id='base'），允许空串（清空底座，只用各 agent 自己的
 * 附加段）。文本上限由 handler 层的 Zod schema 校验，本文件不重复。
 */
export async function updateBasePersona(
  db: PiDb,
  instructions: string,
): Promise<void> {
  await db.prepare(
    "INSERT INTO pi_agent_base_persona (id, instructions, updated_at) " +
      "VALUES ('base', ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET instructions = excluded.instructions, " +
      "updated_at = excluded.updated_at",
  ).bind(instructions, nowIso()).run();
}
