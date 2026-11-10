/**
 * 后台写路径 → App 共享缓存的失效编排。
 *
 * `app-cache.ts` 只提供「按 id 拼键 / 删键」的原语，它不认识 D1；而后台写入拿到的
 * 往往是章 id、正文 id 或源书号，要先反查成 App 端使用的 id（`book_info.id` /
 * `book_chapter.id`）才能拼出正确的键。反查收在这份文件里，写 handler 只调一个
 * `collect*` 再 `flushAppCacheKeys`。
 *
 * 两条时序约定：
 *  - **先收集、后写库、再删键**。删除类 handler（书 / 章 / 正文 / 方剂 / 组成）
 *    必须在写库之前收集：行一旦删掉就反查不到，键会静默漏清。
 *  - **收集时不筛 `deleted_at`**。要的是「受影响的那本书 / 那一章」，与它当前是否
 *    被软删无关；软删的行恰恰最需要把旧缓存清掉。
 *
 * 影响范围（票据 `.scratch/app-datasource-switch/issues/10-t9-cache-purge.md`）：
 *
 * | 写的东西 | 该清的桶 |
 * |---|---|
 * | `book_info` | 目录两桶 + 该书章节两桶 + 该书方剂两桶；可见性变化时再加该书全部正文 |
 * | `book_chapter` | 该章正文两桶 + 所属书章节两桶（章标题也出现在正文响应里） |
 * | `book_chapter_body` | 该章正文两桶 + 中药目录与别名两键 |
 * | `fang_yao` / `fang_yao_body` | 该书方剂两桶 |
 * | `ming_ci` | 无：GetAllMingCi 不走 Worker 桶 |
 */

import {
  appBookChaptersKeys,
  appBookFangKeys,
  appChapterContentKeys,
  appNavKeys,
  appYaoKeys,
} from "./app-cache-keys";
import {deleteWorkerCacheKeys} from "./worker-cache";

/**
 * 反查只需要 `prepare` / `bind` / `first` / `all` 四个成员。三种模块端口
 * （`BookInfoDb` / `BookChapterDb` / `FangYaoDb`）与真 `D1Database` 都满足这个形状，
 * 写 handler 因此可以把自己的 db 直接传进来，不必为清缓存换一个句柄。
 */
interface AppPurgeStatement {
  bind(...values: unknown[]): AppPurgeStatement;
  first(): Promise<Record<string, unknown> | null>;
  all(): Promise<{results: Record<string, unknown>[]}>;
}

export interface AppPurgeDb {
  prepare(query: string): AppPurgeStatement;
}

/** 删掉收集到的键：同一次写里两条路径可能拼出同一把键，先去重再删。 */
export async function flushAppCacheKeys(keys: readonly URL[]): Promise<void> {
  if (keys.length === 0) return;
  const unique = new Map<string, URL>();
  for (const key of keys) unique.set(key.toString(), key);
  await deleteWorkerCacheKeys([...unique.values()]);
}

/** 按源书号（`book_info.book_no`）找 App 端用的书 id。找不到返回 null。 */
async function bookIdOfLegacyBookNo(
  db: AppPurgeDb,
  legacyBookNo: string | null,
): Promise<string | null> {
  if (legacyBookNo === null || legacyBookNo === "") return null;
  const row = await db
    .prepare("SELECT id FROM book_info WHERE book_no = ?")
    .bind(legacyBookNo)
    .first();
  return row ? String(row.id ?? "") || null : null;
}

/**
 * 章所属书的 App 端 id。`source_book_id` 是后台下拉直接选的 `book_info.id`，
 * 优先用它；老数据没有这一列时按源书号 JOIN 回来。
 */
async function bookIdOfChapter(
  db: AppPurgeDb,
  chapterId: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      "SELECT COALESCE(NULLIF(bc.source_book_id, ''), bi.id) AS bookId " +
        "FROM book_chapter bc " +
        "LEFT JOIN book_info bi ON bi.book_no = bc.source_book_legacy_id " +
        "WHERE bc.id = ?",
    )
    .bind(chapterId)
    .first();
  return row ? String(row.bookId ?? "") || null : null;
}

/** 一本书名下的全部章 id（两条引用路径都算，避免只写在 `source_book_id` 的章漏掉）。 */
async function chapterIdsOfBook(
  db: AppPurgeDb,
  bookId: string,
): Promise<string[]> {
  const {results} = await db
    .prepare(
      "SELECT bc.id AS id FROM book_chapter bc " +
        "LEFT JOIN book_info bi ON bi.book_no = bc.source_book_legacy_id " +
        "WHERE bc.source_book_id = ? OR bi.id = ?",
    )
    .bind(bookId, bookId)
    .all();
  return (results ?? []).map((row) => String(row.id ?? "")).filter((id) => id !== "");
}

/** 方剂所属书的 App 端 id（`fang_yao` 只存源书号，要 JOIN 回 `book_info`）。 */
async function bookIdOfFang(
  db: AppPurgeDb,
  fangYaoId: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      "SELECT bi.id AS bookId FROM fang_yao f " +
        "LEFT JOIN book_info bi ON bi.book_no = f.source_book_legacy_id " +
        "WHERE f.id = ?",
    )
    .bind(fangYaoId)
    .first();
  return row ? String(row.bookId ?? "") || null : null;
}

/** `book_info` 的写（建 / 改 / 软删 / 物删）要清的键。 */
export async function collectBookInfoKeys(
  db: AppPurgeDb,
  bookId: string,
  opts: {contentToo?: boolean} = {},
): Promise<URL[]> {
  const keys = [
    ...appNavKeys(),
    ...appBookChaptersKeys(bookId),
    ...appBookFangKeys(bookId),
  ];
  if (opts.contentToo === true) {
    for (const chapterId of await chapterIdsOfBook(db, bookId)) {
      keys.push(...appChapterContentKeys(chapterId));
    }
  }
  return keys;
}

/** `book_chapter` 的写要清的键：该章正文 + 所属书章节表。 */
export async function collectBookChapterKeys(
  db: AppPurgeDb,
  chapterId: string,
): Promise<URL[]> {
  const keys = [...appChapterContentKeys(chapterId)];
  const bookId = await bookIdOfChapter(db, chapterId);
  if (bookId !== null) keys.push(...appBookChaptersKeys(bookId));
  return keys;
}

/**
 * 正文（`book_chapter_body`）的写要清的键。无 db 参数：章 id 直接就是键的成分。
 *
 * 中药目录与别名两键一并清——本草正文（`bencao_yao_name` / `section_text` /
 * `section_note`）进 GetAllZhongYao，`bie_ming` 进别名派生。清两键而不加
 * 「是否本草行」判断：改一行的代价是这两个桶各回源一次，后台写频率远低于读。
 */
export function chapterBodyKeys(chapterId: string): URL[] {
  return [...appChapterContentKeys(chapterId), ...appYaoKeys()];
}

/** 方剂（`fang_yao`）写要清的键：所属书的方剂两桶。 */
export async function collectFangKeys(
  db: AppPurgeDb,
  fangYaoId: string,
): Promise<URL[]> {
  const bookId = await bookIdOfFang(db, fangYaoId);
  return bookId === null ? [] : appBookFangKeys(bookId);
}

/** 按源书号清方剂桶：新建 / 改「挂靠哪本书」时只有载荷里的源书号可用。 */
export async function collectFangBookKeys(
  db: AppPurgeDb,
  sourceBookLegacyId: string | null,
): Promise<URL[]> {
  const bookId = await bookIdOfLegacyBookNo(db, sourceBookLegacyId);
  return bookId === null ? [] : appBookFangKeys(bookId);
}
