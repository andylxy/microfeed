/**
 * Pi 流式读（ADR-0083）的纯逻辑：从 pi.live.generation.message 的 partial 提取
 * 思考 / 正文 / 失败，组装 SSE 快照事件。
 *
 * 抽成纯函数（不依赖 DO / watch 实例）便于直测——生成中思考先出、正文后出，
 * 提取口径必须与 transcript 的落盘解析一致（thinking 块进思考、text 块进
 * 正文、toolCall 丢），否则流式快照与最终落盘的回复会不一致。
 */

import type {PiStreamEvent} from "@/shared/Pi";

/** pi.live 的形状（只取流式需要的字段，不把库内 LiveState 固定进 shared）。 */
export interface PiLiveForStream {
  runFailure?: {reason?: string; message?: string};
  generation?: {message?: {content?: unknown} | null};
}

/**
 * message.content → 思考 + 正文，与 PiAssistant.readEntries 的 transcript 解析同口径：
 * 字符串 content 整体进正文；数组按块 type 取——thinking 块进思考、text 块进正文、
 * 其余（toolCall 等）丢。partial 与最终 entry 走同一提取，保证流式与落盘一致。
 */
export function extractPartialParts(content: unknown): {thinking: string; text: string} {
  if (typeof content === "string") return {thinking: "", text: content};
  if (!Array.isArray(content)) return {thinking: "", text: ""};
  let thinking = "";
  let text = "";
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const block = part as {type?: unknown; thinking?: unknown; text?: unknown};
    if (block.type === "thinking" && typeof block.thinking === "string") {
      thinking += block.thinking;
    } else if (block.type === "text" && typeof block.text === "string") {
      text += block.text;
    }
  }
  return {thinking, text};
}

/**
 * 组装一条 SSE 快照事件。
 *
 * - busy=true：生成中，thinking/text 取 partial 全量快照（非 delta，前端直接渲染）。
 * - done=true：run 结束、partial 已转正为 transcript 的 assistant entry；此帧 thinking/
 *   text 置空（最终内容由前端拉全量 entries 渲染），只带 runFailure 供失败提示。
 */
export function buildStreamEvent(live: PiLiveForStream | undefined, busy: boolean): PiStreamEvent {
  const runFailure = live?.runFailure
    ? {reason: live.runFailure.reason, message: live.runFailure.message}
    : null;
  if (busy) {
    const parts = extractPartialParts(live?.generation?.message?.content);
    return {busy: true, thinking: parts.thinking, text: parts.text, runFailure, done: false};
  }
  return {busy: false, thinking: "", text: "", runFailure, done: true};
}
