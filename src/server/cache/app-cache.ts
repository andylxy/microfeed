/**
 * App 公共数据端点的服务端缓存。
 *
 * 这些端点（GetAllZhongYao / GetAliaZhongYao / GetNav / GetBookChapter …）返回全库
 * 公共数据，内容不随调用者身份变化（GetNav 与 GetBookChapter 按「是否会员」分两个
 * 内容桶，仍不区分具体是谁），但调用方都带 Bearer 凭证，
 * `applyWorkerCachePolicy` 因此把它们强制成 `private, no-store`——
 * 源码里写的 `public, max-age=…` 从未生效，每次请求都打 D1。
 *
 * 这里用 Worker 内的 Cache API 自管缓存：key 是固定的内部 URL（不含用户身份，
 * 同一档位的用户共享同一份）。命中直接回包，未命中才走 D1 并回填。
 * 鉴权仍由端点之前的逻辑负责，缓存只省数据库读取。
 *
 * `GetAllMingCi` 不走这里：它的返回随调用者权限变化（有码全量、无码空数组），
 * 共享缓存会把有码用户的数据吐给无码用户。
 *
 * 缓存名 → 桶 → TTL 档的映射在 `cache-control.ts`；TTL 与开关由那张表给出。
 * 控制项整行缺失时 `parseAppCacheControl` 已把四档填成默认值，这里不再另设兜底。
 *
 * 未命中次数的算式（`ADR-0016`）：`caches.default` 的内容不跨数据中心复制，
 * 且 `cache.put` / `match` 不支持 `stale-while-revalidate`，所以一个键的每日
 * 未命中次数 = `min(当日请求数 R, 86400/TTL × POP 数 P)`。内容档 TTL 取 24 小时
 * 后每键每天只未命中 `P` 次，已到下限；目录档（`nav`）默认 1 小时、配置范围
 * 300~21600 秒，未命中次数按上式随 `ttls.nav` 变化。
 *
 * 陈旧上界是已接受的取舍：这些端点返回的是已出版典籍的静态目录，人工编辑频率远
 * 低于读频率。写路径会显式清缓存（编排在 `app-write-purge.ts`），跨机房的陈旧
 * 窗口由 TTL 兜底。
 */

import {appEnvelope} from "@/server/tcm/envelope";
import {TTL_TIER_OF, type AppCacheBucket} from "@/shared/AppCacheControl";
import {
  APP_CACHE_TAG,
  BUCKET_OF_CACHE,
  readAppCacheControl,
} from "./cache-control";
import {
  APP_STYLE_CONFIG_CACHE,
  appBookChaptersKeys,
  appBookFangKeys,
  appCacheKey,
  appChapterContentKeys,
  appNavKeys,
  appYaoKeys,
} from "./app-cache-keys";
import {
  deleteWorkerCacheKeys,
  readJsonEntry,
  workerCacheOrNull,
  writeJsonEntry,
} from "./worker-cache";

// 缓存名与键拼法在 `app-cache-keys.ts`：那一层没有 `cloudflare:workers` 依赖，
// 后台写 handler 的清桶路径要 import 它（unit 测试跑在纯 Node 环境）。这里原样
// 转发，调用方的导入路径不变。
export * from "./app-cache-keys";

/** App 端点的响应头：JSON 与缓存策略分开取，命中与回源两条路都带同一份。 */
const JSON_CONTENT_TYPE = "application/json;charset=UTF-8";

/** 一个桶写入响应时要带的两条标签：总标签与分桶标签。 */
function cacheTagHeader(bucket: AppCacheBucket): string {
  return `${APP_CACHE_TAG}, ${APP_CACHE_TAG}:${bucket}`;
}

/**
 * `keySuffix` 给「同一逻辑端点、多份不同内容」用：`caches.default` 的键是完整
 * URL，把 bookId 之类拼进路径就能按参数分份共享键，而仍然不含调用者身份
 * （不同用户命中同一份，与身份无关才安全；身份相关的端点禁止进来）。
 *
 * 控制项（方案第 5 节）决定四件事：总开关与按桶开关决定要不要读写缓存，TTL 档
 * 决定 `max-age`，`maxEntryBytes` 决定这条响应要不要写。体积判定用
 * `body.length * 3` 作 UTF-8 字节数的上界——真实编码一次要几毫秒，免费档每次
 * 调用只有 10 ms CPU，大响应（zhongyao 约 2 MB）经不起。
 */
export async function cachedAppResponse(
  cacheName: string,
  load: () => Promise<unknown>,
  keySuffix?: string,
): Promise<Response> {
  const bucket = BUCKET_OF_CACHE[cacheName];
  if (bucket === undefined) {
    throw new Error(`app-cache: 缓存名未登记到控制项：${cacheName}`);
  }
  const control = await readAppCacheControl();
  const ttl = control.ttls[TTL_TIER_OF[bucket]];
  const storage = workerCacheOrNull();
  const bypass = !control.enabled || !control.buckets[bucket] || storage === null;
  const key = appCacheKey(cacheName, keySuffix);

  if (!bypass) {
    let hit: Response | undefined;
    try {
      hit = await storage.match(key);
    } catch {
      hit = undefined;
    }
    if (hit) return hit;
  }

  // 单份 JSON 字符串构造两个 Response（ADR-0049 D13④）：`response.clone()`
  // 会 tee 出双份流缓冲（zhongyao 目录 ≈2MB 时峰值翻倍）；字符串复用没有
  // 这个代价。
  const body = JSON.stringify(appEnvelope(await load()));
  if (bypass) {
    return new Response(body, {headers: {
      "cache-control": "no-store",
      "content-type": JSON_CONTENT_TYPE,
    }});
  }
  if (body.length * 3 > control.maxEntryBytes) {
    return new Response(body, {headers: {
      "cache-control": "no-store",
      "content-type": JSON_CONTENT_TYPE,
    }});
  }
  const headers = {
    "cache-control": `public, max-age=${ttl}`,
    "cache-tag": cacheTagHeader(bucket),
    "content-type": JSON_CONTENT_TYPE,
  };
  const response = new Response(body, {headers});
  try {
    await storage.put(key, new Response(body, {headers}));
  } catch {
    // 缓存写入失败（本地 dev / 权限受限）不阻塞响应，退化为直连 D1。
  }
  return response;
}

/**
 * 通用 JSON read-through：命中返回缓存值；未命中或缓存条目不是合法 JSON 时
 * `load()` 回源、把返回值 stringify 写回缓存（写失败静默退化为直读，下一次
 * 未命中重写）。与 {@link cachedAppResponse} 的差异：对象进出，调用方自己
 * 决定呈现形状。缓存条目可能由旧版本代码写入，返回值一律按未校验的
 * `unknown` 交给调用方归一。
 *
 * TTL 与开关都取自控制项：总开关或该桶关闭时直连回源，TTL 取该桶的档，
 * 写入的条目带 `Cache-Tag` 供跨机房清空。控制项自己读写时不走这里，
 * 否则读控制项要先读控制项。
 */
export async function cachedJson<T>(
  cacheName: string,
  load: () => Promise<T>,
  bucket: AppCacheBucket,
): Promise<T> {
  const key = appCacheKey(cacheName);
  const storage = workerCacheOrNull();
  const control = await readAppCacheControl();
  const bypass = storage === null ||
    !control.enabled ||
    !control.buckets[bucket];
  if (!bypass) {
    const hit = await readJsonEntry<T>(key);
    if (hit !== null) return hit;
  }
  const value = await load();
  if (!bypass) {
    const ttl = control.ttls[TTL_TIER_OF[bucket]];
    await writeJsonEntry(
      key,
      value,
      ttl,
      [APP_CACHE_TAG, `${APP_CACHE_TAG}:${bucket}`],
    );
  }
  return value;
}

/**
 * 清掉一个 {@link cachedJson} 条目（写路径保存后调用）。删除是各 POP 本地
 * 操作（ADR-0049 D13⑤）：处理保存的机房下次请求即回源新值，其余机房等
 * TTL 自然过期。需要跨机房立刻生效时改用 `cache.purge({tags})`。
 */
export async function deleteCachedJson(cacheName: string): Promise<void> {
  await deleteWorkerCacheKeys([appCacheKey(cacheName)]);
}

/**
 * 清掉 App 目录的两只桶（会员 / 公开）。
 *
 * 目录内容 = `settings.book_groups`（分类名与顺序）+ `book_info`（书名 / 作者 /
 * 封面 / 状态 / 分组归属）。分组清单与状态的整表写、批量改派都会改目录，
 * 所以那几条写路径只清这两只桶，不碰章节与方剂。
 */
export async function purgeAppNavCache(): Promise<void> {
  await deleteWorkerCacheKeys(appNavKeys());
}

/**
 * 清掉一本书相关的 App 缓存：目录两桶 + 该书章节表两桶。
 *
 * 书状态从「公开」改成「会员」时，公开桶里旧的那份必须立刻消失——否则非会员
 * 最多还能看 1 小时（目录档 `nav` 默认 TTL 3600 秒）。书的标题 / 作者也在目录里，
 * 所以任何书变更都清目录。
 *
 * 这两只桶的键都按 App 端传的 `book_info.id` 拼（不是源书号）。正文桶与方剂桶
 * 不在这里：正文按章、方剂按书各有一套，由
 * `src/server/cache/app-write-purge.ts` 按写路径的实际影响范围编排。
 *
 * 这一组函数是「已知 id、单发清理」的原语。后台模块的写路径要按写后的外键
 * 反查一堆键（章 → 书、正文 → 章、方 → 书），走 `app-write-purge.ts`。
 */
export async function purgeAppBookCache(bookId: string): Promise<void> {
  await deleteWorkerCacheKeys([
    ...appNavKeys(),
    ...appBookChaptersKeys(bookId),
  ]);
}

/**
 * 清掉一章正文的两只桶（ADR-0048 D2）。
 *
 * 后台改章 / 改正文走 `app-write-purge.ts` 的 `collectBookChapterKeys` /
 * `chapterBodyKeys`；这里保留按章 id 的单发版本，供已知章 id 的调用方直接清。
 */
export async function purgeAppChapterContentCache(
  chapterId: string,
): Promise<void> {
  await deleteWorkerCacheKeys(appChapterContentKeys(chapterId));
}

/** 清掉一本书方剂表的两只桶（ADR-0048 D2）。 */
export async function purgeAppBookFangCache(bookId: string): Promise<void> {
  await deleteWorkerCacheKeys(appBookFangKeys(bookId));
}

/**
 * 清掉全库中药目录与别名两桶（ADR-0049 D2）：中药行携带 bieMing，一条中药
 * 写入同时使 GetAllZhongYao（含经疏正文）与 GetAliaZhongYao（派生别名）陈旧，
 * 所以 yao 写与经疏 section 写清两键。
 */
export async function purgeAppYaoCache(): Promise<void> {
  await deleteWorkerCacheKeys(appYaoKeys());
}

/** 清掉标记样式目录桶（后台增删改一个标记就清，`version` 随之变化）。 */
export async function purgeAppStyleConfigCache(): Promise<void> {
  await deleteWorkerCacheKeys([appCacheKey(APP_STYLE_CONFIG_CACHE)]);
}
