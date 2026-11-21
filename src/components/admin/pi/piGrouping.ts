/**
 * Pi 列表分组：记忆页按 category、笔记页按 projectKey，两处同形状 ——
 * 空键统一落到哨兵组，组名按 locale 排序。
 */

/** 空键的 Map 键；用含 NUL 的哨兵，用户输入不可能撞上。 */
export const UNGROUPED_KEY = "\u0000grouped";

/** 按 `keyOf` 分组；组名空串归到哨兵组，返回按组名 locale 排序的条目列表。 */
export function groupByKey<T>(items: readonly T[], keyOf: (item: T) => string): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item) || UNGROUPED_KEY;
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
}
