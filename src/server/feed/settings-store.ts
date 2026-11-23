/**
 * `settings` 表的单行读写，与 `FeedDb` 的实例方法同源。
 *
 * 抽成自由函数是为了让只需要一个开关的调用方（缓存控制项）不必构造 `FeedDb`
 * 实例——那个类会连带引入媒体存储与主题模块。`FeedDb.getSettingsCategory` /
 * `setSettingsCategory` 委托到这里，SQL 因此仍然只有一处。
 */

import {nowInstant} from "@/shared/DateTime";

/** 按 category 主键点查一行，返回解析后的 JSON；缺行与坏 JSON 一律 null。 */
export async function readSettingsCategory<T>(
  db: D1Database,
  category: string,
): Promise<T | null> {
  const row = await db.prepare(
    "SELECT data FROM settings WHERE category = ? LIMIT 1",
  ).bind(category).first() as Record<string, unknown> | null;
  if (!row) return null;
  try {
    return JSON.parse(String(row["data"] ?? "")) as T;
  } catch {
    return null;
  }
}

/**
 * Upsert 一个 settings 行。`data` 是已经序列化好的 JSON 文本。
 *
 * `created_at` / `updated_at` 显式写 ISO 8601（ADR-0088：`settings` 属上游核心表域，
 * 该域统一 ISO）。此前靠 `DEFAULT CURRENT_TIMESTAMP`，产出 `YYYY-MM-DD HH:MM:SS`，
 * 与 `api-keys` / `FeedDb` 写的 ISO 混在同一列，导致 `ORDER BY updated_at` 与
 * `WHERE updated_at >= ?` 失真（迁移 0212 已把存量归一，这里补上写入端）。
 * `updated_at` 仍只作观测：需要可审计时间戳的调用方把时间写在 `data` 里面。
 */
export async function writeSettingsCategory(
  db: D1Database,
  category: string,
  data: string,
): Promise<void> {
  const now = nowInstant();
  await db.prepare(
    "INSERT INTO settings (category, data, created_at, updated_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(category) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
  ).bind(category, data, now, now).run();
}
