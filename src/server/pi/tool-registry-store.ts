/**
 * Pi 工具全局启停存储层（用户 2026-11-26 拍板「先做工具」）。
 *
 * 配置表 `pi_tool_registry`（name 主键 = 对话工具名），存每个对话工具的全局启停位。
 * 库无行时由调用方回落「启用」——本文件读侧对缺行返回 null / 空，由装配层决定回落，
 * 与底座人设（base-persona-store）的「无行回落常量」同款思路。
 *
 * description **不存库**：工具名与描述的唯一真源是各工具 builder（`defineTool`），
 * 展示时由 registry 层现算，本表只存启停位这一个真源，避免两处维护描述文本分叉。
 *
 * 执行器 5 工具不进本表（方案分叉②拍板）：执行器是无人监督跑的 cron 最小权限路径
 * （ADR-0091），有自己的白名单装配（executorToolset），不按本表过滤。
 *
 * 写权限在 handler 层按 `content:pi-agents:manage` 守卫，本文件只负责读写。
 * `timeNow` 不可禁的特例也在 handler 层拦（store 保持纯读写，不掺业务规则）。
 */

import {nowIso} from "./store";
import type {PiDb} from "./types";

/** 管理页列表行：工具名 + 启停位。description 由 registry 层 join 进来，不落库。 */
export interface PiToolRegistryRow {
  readonly name: string;
  readonly enabled: boolean;
  readonly updatedAt: string;
}

/**
 * 读全量启停位。库无行返回空数组（调用方把「没行」当「全部启用」）。
 * 只反映显式写入过的工具；没写入过的工具默认启用，无需占行。
 */
export async function listToolRegistry(db: PiDb): Promise<PiToolRegistryRow[]> {
  const result = await db.prepare(
    "SELECT name, enabled, updated_at FROM pi_tool_registry ORDER BY name ASC",
  ).all();
  return result.results.map((row) => ({
    name: String(row.name),
    enabled: Number(row.enabled) === 1,
    updatedAt: String(row.updated_at),
  }));
}

/**
 * 装配过滤用的禁用名单（`installPiTools` 每次装配读一次）。
 *
 * 返回 `enabled = 0` 的工具名集合；空集 = 全部启用（含「表里还没行」的初始态）。
 * 装配层据此把禁用工具排除出 registry，全站所有 agent 即见不到。
 */
export async function getDisabledToolNames(db: PiDb): Promise<Set<string>> {
  const result = await db.prepare(
    "SELECT name FROM pi_tool_registry WHERE enabled = 0",
  ).all();
  return new Set(result.results.map((row) => String(row.name)));
}

/**
 * 切换单个工具的启停位。UPSERT 单行（name 主键），只动 enabled 与 updated_at。
 *
 * 幂等：重复写同一个 enabled 值无害（覆盖同值）。行是否存在都落到目标态。
 */
export async function setToolEnabled(
  db: PiDb,
  name: string,
  enabled: boolean,
): Promise<void> {
  await db.prepare(
    "INSERT INTO pi_tool_registry (name, enabled, updated_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, " +
      "updated_at = excluded.updated_at",
  ).bind(name, enabled ? 1 : 0, nowIso()).run();
}
