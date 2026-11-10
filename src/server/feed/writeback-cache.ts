import {cache} from "cloudflare:workers";

import FeedDb from "@/server/feed/FeedDb";
import {PUBLIC_CACHE_TAGS} from "@/server/cache/public-cache";

/**
 * raw-SQL 定稿写回（`writeItemContent` 系：评审批准、纠错定稿、中药/术语
 * 重写）绕过 `FeedCrudManager` 保存路径，CDN Cache-Tag 不会自动失效
 * （ADR-0049 D3）——这里补齐：写在调用方已提交之后调用本函数。
 *
 * 只清 CDN 标签。App 共享桶不在其中：那些端点已切到独立模块表（ADR-0074），
 * `items` 写入不再影响它们；新模块的写路径自己清桶
 * （`src/server/cache/app-write-purge.ts`）。
 */
export async function purgeWritebackCaches(
  runtimeEnv: Env,
  request: Request,
  itemId: string,
): Promise<void> {
  const database = new FeedDb(runtimeEnv, request, cache);
  await database.purgePublicCacheTags([
    PUBLIC_CACHE_TAGS.PUBLIC,
    PUBLIC_CACHE_TAGS.ITEMS,
    PUBLIC_CACHE_TAGS.CHANNEL_PRIMARY,
    PUBLIC_CACHE_TAGS.item(itemId),
  ]);
}
