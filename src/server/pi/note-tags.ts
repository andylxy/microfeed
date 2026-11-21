/**
 * Pi 笔记标签字典（ADR-0086）的读写层。
 *
 * 字典存 `settings` 表 category='pi_note_tags'，**全站单份、跨用户共享**——
 * 所有用户看到同一套标签（用户拍板接受，偏离 Pi owner 隔离铁律，见 ADR-0086 D1）。
 * 笔记「引用」了哪些标签仍随 `pi_note.ext1` 按笔记行 owner 隔离。
 *
 * 与 `src/server/book-info/groups.ts` 同构：读一行 settings、整表覆盖写、
 * 缺行回落空数组、已存在却形状非法 fail-closed。字典形状真源在 `@/shared/Pi`
 * （`piNoteTagDictionarySchema`），此处只留 IO + 校验编排。
 */

import {SETTINGS_CATEGORIES} from "@/shared/Constants";
import {readSettingsCategory, writeSettingsCategory} from "@/server/feed/settings-store";
import {piNoteTagDictionarySchema, type PiNoteTag} from "@/shared/Pi";

/** 键长 12 < `settings.category` 的 VARCHAR(20)。 */
const CATEGORY = SETTINGS_CATEGORIES.PI_NOTE_TAGS;

/**
 * 读标签字典。缺行回落空数组（首次使用仍能建标签），已存在却形状非法
 * fail-closed 抛错，不静默吞成空（镜像 `book-info/groups.ts` 口径）。
 */
export async function loadPiNoteTags(db: D1Database): Promise<PiNoteTag[]> {
  const parsed = await readSettingsCategory<unknown>(db, CATEGORY);
  if (parsed == null) return [];
  const result = piNoteTagDictionarySchema.safeParse(parsed);
  if (!result.success) {
    throw new Error("invalid_pi_note_tags");
  }
  return result.data;
}

/** 整份覆盖写标签字典。调用方先过 `piNoteTagDictionaryInputSchema` 校验。 */
export async function savePiNoteTags(
  db: D1Database,
  tags: PiNoteTag[],
): Promise<void> {
  await writeSettingsCategory(db, CATEGORY, JSON.stringify(tags));
}
