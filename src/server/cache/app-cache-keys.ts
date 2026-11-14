/**
 * App 共享缓存的**键**：缓存名、键后缀与按 id 的键集合。
 *
 * 这一层只有字符串拼接，没有 IO、不碰 `cloudflare:workers`——后台模块的写
 * handler 会 import 它来清桶，而那些 handler 的 unit 测试跑在纯 Node 环境
 * （`cloudflare:workers` 不可解析，见 ADR-0071 记录的同名坑）。读写与清空动作
 * 留在 `app-cache.ts`（要读控制项、要 `caches.default`）。
 *
 * 键是 `https://app-cache.microfeed.internal/app/<cacheName>[/<keySuffix>]`。
 * 后缀不进百分号编码：它由内部生成（档位 `member` / `public`，或经白名单的
 * `<bookId>:<tier>`），冒号是分隔符。
 *
 * `GetAllMingCi` 不走这套桶：它的返回随调用者权限变化（有码全量、无码空数组），
 * 共享缓存会把有码用户的数据吐给无码用户。
 */

import type {AppNavTier} from "@/server/tcm/reads";
import {workerCacheKey} from "./worker-cache";

const APP_CACHE_ORIGIN = "https://app-cache.microfeed.internal";

/** 目录端点的缓存名；写缓存与清缓存共用这一个值。 */
export const APP_NAV_CACHE = "nav-v3";
/** 目录的两只内容桶：会员与公开。 */
export const APP_NAV_TIERS = ["member", "public"] as const;
/** 一本书的章节目录缓存名（键后缀是 `<bookId>:<tier>`）。
 *
 *  带 `-v2`：目录口径改过一次（排序键 `chapter_section` → `chapter_no`，并去掉
 *  `is_enable` 过滤），旧键里的响应是错的且 TTL 24h、部署不会失效，换名字让新
 *  响应落到新键，旧条目自然过期。改这里必须同步 `cache-control.ts` 的
 *  `BUCKET_OF_CACHE`。 */
export const APP_BOOK_CHAPTERS_CACHE = "book-chapters-v2";
/** 章节正文缓存名（ADR-0048 D2；键后缀是 `<chapterId>:<tier>`）。 */
export const APP_CHAPTER_CONTENT_CACHE = "chapter-content-v1";
/** 一本书的方剂缓存名（ADR-0048 D2；键后缀是 `<bookId>:<tier>`）。 */
export const APP_BOOK_FANG_CACHE = "book-fang-v1";
/** 全库中药目录缓存名（GetAllZhongYao；无 tier 分桶，内容不随身份变化）。 */
export const APP_ZHONGYAO_CACHE = "zhongyao";
/** 全库别名缓存名（GetAliaZhongYao；含派生别名，随中药 bieMing 与手工别名变化）。 */
export const APP_YAO_ALIASES_CACHE = "yao-aliases";
/** 标记样式目录缓存名（GetTipsStyleConfig；`version` 字段供 App 判新旧）。 */
export const APP_STYLE_CONFIG_CACHE = "style-config";
/** 登录方式配置缓存名（ADR-0050 D3；写缓存与保存清理共用这一个值）。 */
export const APP_LOGIN_METHODS_CACHE = "login-methods";

/**
 * 缓存键 id 白名单：字母、数字、下划线、连字符，1-64 位。本机快照的 channel /
 * item id 都是 11 位字母数字（导入 id 同形），放到 64 位留足余量。
 *
 * bookId / chapterId 都是查询参数，先进白名单再进缓存键：`/` `\` `?` `#` `:`
 * 这类字符会被 URL 归一化改写键的写法（`a/../b` 与 `b` 同键、`#` 之后整段掉出
 * 路径），放行即允许用一个键换掉另一本书/另一章的缓存条目。真实 id 用不到
 * 这些字符。
 */
const APP_CACHE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 缓存键：`/app/<cacheName>[/<keySuffix>]`。写缓存与清缓存共用这一处拼法，
 * 两边不会因为各拼一遍而清错键。
 *
 * 外部输入只有 bookId / chapterId 一处，进后缀前先过
 * {@link bookChaptersKeySuffix} 的白名单，URL 归一化没有可乘之机。
 */
export function appCacheKey(cacheName: string, keySuffix?: string): URL {
  const suffix = keySuffix === undefined ? "" : `/${keySuffix}`;
  return workerCacheKey(
    APP_CACHE_ORIGIN,
    `/app/${encodeURIComponent(cacheName)}${suffix}`,
  );
}

/** 键后缀的统一拼法 `<id>:<tier>`：id 先过白名单，非法值返回 null。 */
function idTierKeySuffix(id: string, tier: AppNavTier): string | null {
  return APP_CACHE_ID_PATTERN.test(id) ? `${id}:${tier}` : null;
}

/**
 * 章节目录缓存键的后缀 `<bookId>:<tier>`：写（GetBookChapter）与清
 * （collectBookChapterKeys）共用这一处拼法，两边不会各拼一遍而清错键。
 */
export function bookChaptersKeySuffix(
  bookId: string,
  tier: AppNavTier,
): string | null {
  return idTierKeySuffix(bookId, tier);
}

/** 章节正文缓存键的后缀 `<chapterId>:<tier>`（ADR-0048 D2）。 */
export function chapterContentKeySuffix(
  chapterId: string,
  tier: AppNavTier,
): string | null {
  return idTierKeySuffix(chapterId, tier);
}

/** 方剂缓存键的后缀 `<bookId>:<tier>`（ADR-0048 D2）。 */
export function bookFangKeySuffix(
  bookId: string,
  tier: AppNavTier,
): string | null {
  return idTierKeySuffix(bookId, tier);
}

/** 目录两只桶的缓存键（会员 / 公开）。 */
export function appNavKeys(): URL[] {
  return APP_NAV_TIERS.map((tier) => appCacheKey(APP_NAV_CACHE, tier));
}

/** 一本书章节表的缓存键（两档）。 */
export function appBookChaptersKeys(bookId: string): URL[] {
  const keys: URL[] = [];
  for (const tier of APP_NAV_TIERS) {
    const suffix = bookChaptersKeySuffix(bookId, tier);
    if (suffix !== null) keys.push(appCacheKey(APP_BOOK_CHAPTERS_CACHE, suffix));
  }
  return keys;
}

/** 一章正文的缓存键（两档）。 */
export function appChapterContentKeys(chapterId: string): URL[] {
  const keys: URL[] = [];
  for (const tier of APP_NAV_TIERS) {
    const suffix = chapterContentKeySuffix(chapterId, tier);
    if (suffix !== null) {
      keys.push(appCacheKey(APP_CHAPTER_CONTENT_CACHE, suffix));
    }
  }
  return keys;
}

/** 一本书方剂表的缓存键（两档）。 */
export function appBookFangKeys(bookId: string): URL[] {
  const keys: URL[] = [];
  for (const tier of APP_NAV_TIERS) {
    const suffix = bookFangKeySuffix(bookId, tier);
    if (suffix !== null) keys.push(appCacheKey(APP_BOOK_FANG_CACHE, suffix));
  }
  return keys;
}

/** 全库中药目录 + 派生别名两键（同一次中药写会让两者同时陈旧）。 */
export function appYaoKeys(): URL[] {
  return [
    appCacheKey(APP_ZHONGYAO_CACHE),
    appCacheKey(APP_YAO_ALIASES_CACHE),
  ];
}
