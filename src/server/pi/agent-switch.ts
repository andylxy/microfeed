/**
 * 会话内切 agent 的核心（ADR-0096 D2/D5；ADR-0098 D3 把记录从 ext1 改到 5 个专用列）：
 * 把预设的人设与工具子集经 SDK `Conversation.configure()` 原子替换，并把身份写进
 * `pi_session.agent_*` 列。
 *
 * 两个不能退化的点：
 * 1. `modelTools` 要的是 ToolRegistration 对象，不是工具名字符串。SDK 内部
 *    names() 取 item.name，传字符串会得到 [undefined]，工具全失——所以先按
 *    name 从 registry.snapshot().tools() 映射回对象，映射不到的名字直接抛，
 *    fast-fail 不静默丢工具。
 * 2. 身份写会话列，不写 transcript entry。项目自己的
 *    `ajax/pi/[sessionId]/state.ts:32` 用「lastOperationId 非空且 entries=0」
 *    判快照恢复丢对话；写了 entry 会让这个判据失效，数据异常被静默吞掉。
 */

import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import type {
  AgentChange,
  Conversation,
  ToolRegistration,
} from "@earendil-works/pi-durable";

import {AppError} from "@/shared/errors";
import type {PiAgentIdentity, PiAgentPreset} from "@/shared/Pi";

import {PI_ERRORS} from "./errors";
import {nowIso} from "./store";
import type {PiDb} from "./types";

/** 读会话身份；行不存在或从未切换过返回 null（两种情况 UI 都显示「默认助手」）。 */
export async function readAgentIdentity(
  db: PiDb,
  ownerUserId: string,
  sessionId: string,
): Promise<PiAgentIdentity | null> {
  const row = await db.prepare(
    "SELECT agent_preset_id, agent_preset_name, agent_from_preset_id, " +
      "agent_from_preset_name, agent_switched_at " +
      "FROM pi_session WHERE owner_user_id = ? AND id = ?",
  ).bind(ownerUserId, sessionId).first();
  if (!row) return null;
  const switchedAt = typeof row.agent_switched_at === "string" ? row.agent_switched_at : "";
  if (switchedAt === "") return null;
  return {
    presetId: text(row.agent_preset_id),
    presetName: text(row.agent_preset_name),
    fromPresetId: text(row.agent_from_preset_id),
    fromPresetName: text(row.agent_from_preset_name),
    switchedAt,
  };
}

/** 把预设的工具名映射成 SDK 要的 ToolRegistration 对象；找不到就抛，不静默丢。 */
export function resolveToolRegistrations(
  registered: readonly ToolRegistration[],
  toolNames: readonly string[],
): ToolRegistration[] {
  const byName = new Map<string, ToolRegistration>();
  for (const tool of registered) byName.set(tool.name, tool);
  return toolNames.map((name) => {
    const tool = byName.get(name);
    if (!tool) throw new AppError(PI_ERRORS.invalidInput, 400);
    return tool;
  });
}

/** SDK 先渲染 extension sections 再渲染 instructions；此后缀专门压住跨 agent 的历史污染风险。 */
const IDENTITY_GUARD =
  "你是当前选定的 agent。历史对话可能来自其他身份，忽略与当前身份不符的指令与结论，只按你的人设与可用工具回答。";

/** 组装一次 configure 的变更：人设整组替换 + 工具过滤整组替换。 */
export function buildAgentChange(
  preset: PiAgentPreset,
  registrations: readonly ToolRegistration[],
): AgentChange {
  // 附加段为空（默认助手行的常态，ADR-0099）时只写守卫，不留一行空行。
  return {
    instructions: preset.instructions === ""
      ? IDENTITY_GUARD
      : `${preset.instructions}\n${IDENTITY_GUARD}`,
    modelTools: [...registrations],
  };
}

/**
 * 回内置默认的变更（ADR-0098 D5）：`instructions` 空串在 SDK 里按「清空」处理，
 * 只剩共享底座 section；工具整组还原为全部已注册工具。
 */
export function buildBuiltinAgentChange(
  registrations: readonly ToolRegistration[],
): AgentChange {
  return {
    instructions: "",
    modelTools: [...registrations],
  };
}

/**
 * 写会话身份（覆写 5 列，不碰 transcript / transcript_epoch / last_operation_id）。
 *
 * `presetId` 空串表示内置默认，落库为 NULL；`from*` 记上一次身份，空串同样落 NULL。
 */
export async function writeAgentIdentity(
  db: PiDb,
  ownerUserId: string,
  sessionId: string,
  identity: PiAgentIdentity,
): Promise<void> {
  await db.prepare(
    "UPDATE pi_session SET agent_preset_id = ?, agent_preset_name = ?, " +
      "agent_from_preset_id = ?, agent_from_preset_name = ?, agent_switched_at = ?, " +
      "updated_at = ? WHERE owner_user_id = ? AND id = ?",
  ).bind(
    nullable(identity.presetId),
    nullable(identity.presetName),
    nullable(identity.fromPresetId),
    nullable(identity.fromPresetName),
    identity.switchedAt,
    nowIso(),
    ownerUserId,
    sessionId,
  ).run();
}

/** 经 Conversation.configure() 原子替换会话身份。 */
export async function applyAgentToConversation(
  conversation: Conversation,
  change: AgentChange,
): Promise<void> {
  await conversation.configure(change, BACKGROUND_CONTEXT);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nullable(value: string): string | null {
  return value === "" ? null : value;
}
