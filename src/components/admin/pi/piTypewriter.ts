/**
 * Pi 对话打字机的纯逻辑（从 PiChatTab 抽出，便于单测）。
 *
 * 打字机只做视觉呈现：轮询拿到完整 transcript 后，新出现的 assistant 消息
 * 从 0 字逐步揭示到全文；历史消息初次加载即全文。不碰后端、不新增端点。
 */

/** 揭示逻辑只需要这三个字段，调用方传 PiEntry 或测试桩都行。 */
export interface RevealEntry {
  id: string;
  role: string;
  text: string;
}

/** 每条 assistant 消息已揭示的字符数。 */
export type RevealMap = Record<string, number>;

/** 打字机每 tick 推进的字符数与间隔（由组件注入定时器，本文件只算数）。 */
export const TYPEWRITER_INTERVAL_MS = 25;
export const TYPEWRITER_CHARS_PER_TICK = 2;

/** 按 Unicode 码点计长：slice(0, n) 会把 emoji 的代理对截成半个字符。 */
function charLength(text: string): number {
  return Array.from(text).length;
}

/**
 * 同步已见消息并产出新消息的初始揭示值。
 *
 * - 历史消息（isFirst=true，即本会话首次加载）：直接全文，不重播打字机。
 * - 新消息（isFirst=false）：从 0 开始逐字。
 * - 空文本 assistant（工具调用占位，text.length=0）：记 0 即满，不留待揭示，
 *   否则 `advanceReveal` 因 text 为空无进度，消息永久停在空文本。
 *
 * 返回新的 RevealMap（不可变，不修改入参）与更新后的 seen 集合。
 */
export function syncRevealProgress(
  serverEntries: RevealEntry[],
  prevRevealed: RevealMap,
  seen: Set<string>,
  isFirst: boolean,
): {revealed: RevealMap; seen: Set<string>} {
  const nextSeen = new Set(seen);
  const fresh: RevealMap = {};
  for (const entry of serverEntries) {
    if (entry.role !== "assistant" || nextSeen.has(entry.id)) continue;
    nextSeen.add(entry.id);
    const total = charLength(entry.text);
    fresh[entry.id] = isFirst || total === 0 ? total : 0;
  }
  if (Object.keys(fresh).length === 0) {
    return {revealed: prevRevealed, seen: nextSeen};
  }
  return {revealed: {...prevRevealed, ...fresh}, seen: nextSeen};
}

/**
 * 推进一 tick：把所有「已见且未揭示完」的 assistant 文本字符数 +N，上限为全文长度。
 * 空文本跳过；没有可推进项时返回原对象（引用相等），便于调用方避免无谓 setState。
 */
export function advanceReveal(
  entries: RevealEntry[],
  revealed: RevealMap,
): RevealMap {
  const next: RevealMap = {...revealed};
  let moved = false;
  for (const entry of entries) {
    if (entry.role !== "assistant" || entry.text.length === 0) continue;
    const total = charLength(entry.text);
    const shown = revealed[entry.id] ?? 0;
    if (shown < total) {
      next[entry.id] = Math.min(total, shown + TYPEWRITER_CHARS_PER_TICK);
      moved = true;
    }
  }
  return moved ? next : revealed;
}

/**
 * 按揭示数截断 assistant 文本，得到用于渲染的条目（user 等角色原样）。
 *
 * 揭示表里没有该 id 时返回全文：轮询若因 409/异常没走到 syncReveal，
 * 也不能让一条已有正文的回复显示成空串（表现为「要刷新才看到」）。
 */
export function displayText(entry: RevealEntry, revealed: RevealMap): string {
  if (entry.role !== "assistant") return entry.text;
  const shown = revealed[entry.id];
  return shown === undefined ? entry.text : Array.from(entry.text).slice(0, shown).join("");
}
