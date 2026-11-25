/**
 * 会话内切 agent 的核心（ADR-0096 D2/D5）：把预设的人设与工具子集经 SDK
 * `Conversation.configure()` 原子替换，并把切换记录写 pi_session.ext1。
 *
 * 两个不能退化的点：
 * 1. `modelTools` 要的是 ToolRegistration 对象，不是工具名字符串。SDK 内部
 *    names() 取 item.name，传字符串会得到 [undefined]，工具全失——所以先按
 *    name 从 registry.snapshot().tools() 映射回对象，映射不到的名字直接抛，
 *    fast-fail 不静默丢工具。
 * 2. 切换记录写 ext1（覆写单值），不写 transcript entry。项目自己的
 *    `ajax/pi/[sessionId]/state.ts:32` 用「lastOperationId 非空且 entries=0」
 *    判快照恢复丢对话；写了 entry 会让这个判据失效，数据异常被静默吞掉。
 */

import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import type {
  AgentChange,
  Conversation,
  ToolRegistration,
} from "@earendil-works/pi-durable";

import type {PiAgentPreset} from "@/shared/Pi";

import {nowIso} from "./store";
import type {PiDb} from "./types";

/** 会话侧切换记录的形状；ext1 是 JSON 单值，覆写不追加。 */
export interface PiAgentSwitchRecord {
  presetId: string;
  presetName: string;
  switchedAt: string;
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
    if (!tool) throw new Error(`agent preset references unregistered tool: ${name}`);
    return tool;
  });
}

/** 组装一次 configure 的变更：人设整组替换 + 工具过滤整组替换。 */
export function buildAgentChange(
  preset: PiAgentPreset,
  registrations: readonly ToolRegistration[],
): AgentChange {
  return {
    instructions: preset.instructions,
    modelTools: [...registrations],
  };
}

/** 把切换记录写进 pi_session.ext1（覆写单值），不碰 transcript / transcript_epoch。 */
export async function writeSwitchRecord(
  db: PiDb,
  ownerUserId: string,
  sessionId: string,
  record: PiAgentSwitchRecord,
): Promise<void> {
  await db.prepare(
    "UPDATE pi_session SET ext1 = ?, updated_at = ? WHERE owner_user_id = ? AND id = ?",
  ).bind(JSON.stringify(record), nowIso(), ownerUserId, sessionId).run();
}

/** 经 Conversation.configure() 原子替换会话身份，随后记录切换。 */
export async function applyAgentToConversation(
  conversation: Conversation,
  preset: PiAgentPreset,
  registrations: readonly ToolRegistration[],
): Promise<void> {
  await conversation.configure(buildAgentChange(preset, registrations), BACKGROUND_CONTEXT);
}
