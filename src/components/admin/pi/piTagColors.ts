/**
 * Pi 笔记标签的稳定配色（ADR-0086）。
 *
 * 标签名 → 色相：字符码累加取模，逐字符确定，不依赖 locale 或插入顺序——
 * 同一标签在编辑器选择器与左栏列表里始终同色。色相刻意避开状态徽章用的
 * 琥珀（待确认）与中性灰（历史），标签与状态一眼可分。
 *
 * 与 `PiMemoryTab` 的 `CATEGORY_TONES` 同构；抽出来是因为标签色在设置分区、
 * 笔记编辑器、左栏三处都要用，不再各写一份。
 */

export const TAG_TONES = {
  blue: {
    text: "text-blue-700 dark:text-blue-300",
    dot: "bg-blue-500",
    badge: "border-blue-500/40 bg-blue-500/20 text-blue-700 dark:text-blue-300",
  },
  violet: {
    text: "text-violet-700 dark:text-violet-300",
    dot: "bg-violet-500",
    badge: "border-violet-500/40 bg-violet-500/20 text-violet-700 dark:text-violet-300",
  },
  teal: {
    text: "text-teal-700 dark:text-teal-300",
    dot: "bg-teal-500",
    badge: "border-teal-500/40 bg-teal-500/20 text-teal-700 dark:text-teal-300",
  },
  rose: {
    text: "text-rose-700 dark:text-rose-300",
    dot: "bg-rose-500",
    badge: "border-rose-500/40 bg-rose-500/20 text-rose-700 dark:text-rose-300",
  },
  sky: {
    text: "text-sky-700 dark:text-sky-300",
    dot: "bg-sky-500",
    badge: "border-sky-500/40 bg-sky-500/20 text-sky-700 dark:text-sky-300",
  },
  fuchsia: {
    text: "text-fuchsia-700 dark:text-fuchsia-300",
    dot: "bg-fuchsia-500",
    badge: "border-fuchsia-500/40 bg-fuchsia-500/20 text-fuchsia-700 dark:text-fuchsia-300",
  },
} as const;

const TAG_TONE_KEYS = Object.keys(TAG_TONES) as (keyof typeof TAG_TONES)[];

/** 标签名 → 色相。空串也走取模，返回确定色（不会 undefined）。 */
export function tagTone(name: string) {
  let sum = 0;
  for (const ch of name) sum = (sum * 31 + (ch.codePointAt(0) ?? 0)) % 9973;
  const key = TAG_TONE_KEYS[sum % TAG_TONE_KEYS.length]!;
  return TAG_TONES[key];
}
