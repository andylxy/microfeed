import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {env} from "cloudflare:workers";

import {
  APP_BOOK_CHAPTERS_CACHE,
  APP_BOOK_FANG_CACHE,
  APP_CHAPTER_CONTENT_CACHE,
  APP_NAV_CACHE,
  APP_YAO_ALIASES_CACHE,
  APP_ZHONGYAO_CACHE,
  cachedAppResponse,
  purgeAppBookCache,
  purgeAppBookFangCache,
  purgeAppChapterContentCache,
  purgeAppYaoCache,
} from "@/server/cache/app-cache";
import {
  createBookChapterBodyHandler,
  updateBookChapterBodyHandler,
} from "@/server/book-chapter/handlers";
import {updateBookInfoHandler} from "@/server/book-info/handlers";
import {updateFangYaoBodyHandler} from "@/server/fang-yao/handlers";
import {updateZhongYaoHandler} from "@/server/zhong-yao/handlers";

const db = env.FEED_DB;

// 后台写路径 → App 共享桶的失效（ADR-0048 桶 / ADR-0074 数据源）。
//
// 断言方式：先 `cachedAppResponse` 写一条，调 handler，再写一次同一键——
// 桶被清则回源计数 +1，没清则仍命中。测试池里 `caches.default` 可用，所以
// 走的是真实缓存而不是 mock（与 `app-cache.test.ts` 同一手法）。
//
// 数据全部自造：书号用 9900001 段、名称带「测」，真实种子（10 书 / 445 章 /
// 804 方）不受影响；afterEach 逆序删掉本文件插入的行。
const BOOK_ID = "tcmbook90001";
const BOOK_NO = 9900001;
const INSERTED: {table: string; id: string}[] = [];

// 目录 / 中药 / 方剂三只桶没有 id 后缀或共用同一本书，前一个用例写进去的条目
// 会让后一个用例的第一次 `warm()` 直接命中。每个用例前清干净（这些键对
// 别的测试文件也是共享的，所以不能只靠 afterEach）。
beforeEach(async () => {
  await purgeAppBookCache(BOOK_ID);
  await purgeAppBookFangCache(BOOK_ID);
  await purgeAppYaoCache();
  for (const chapterId of ["tcmch900001", "tcmch900002", "tcmch900003", "tcmch900004"]) {
    await purgeAppChapterContentCache(chapterId);
  }
});

afterEach(async () => {
  if (INSERTED.length === 0) return;
  for (const {table, id} of [...INSERTED].reverse()) {
    await db.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id).run();
  }
  INSERTED.length = 0;
});

function track(table: string, id: string): string {
  INSERTED.push({table, id});
  return id;
}

async function seedBookInfo(
  id: string,
  opts: {no?: number; hotBook?: number} = {},
): Promise<string> {
  track("book_info", id);
  await db
    .prepare(
      "INSERT INTO book_info (id, book_name, case_division, case_tag, book_no, " +
        "author, cheng_shu, image_url, hot_book, is_enable) " +
        "VALUES (?, '测书', 'shanghan', '5', ?, '张仲景', '汉', 'Upload/a.jpg', ?, 1)",
    )
    .bind(id, String(opts.no ?? BOOK_NO), opts.hotBook ?? 0)
    .run();
  return id;
}

async function seedChapter(
  id: string,
  bookLegacyNo: number,
  chapterNo: number,
): Promise<string> {
  track("book_chapter", id);
  // `chapter_no` 是全局 UNIQUE（真实种子占 1..445），自造用 9900000 段。
  await db
    .prepare(
      "INSERT INTO book_chapter (id, chapter_no, chapter_header, " +
        "source_book_legacy_id, chapter_section, is_enable) VALUES (?, ?, '测卷', ?, '1', 1)",
    )
    .bind(id, chapterNo, String(bookLegacyNo))
    .run();
  return id;
}

async function seedBody(
  id: string,
  chapterId: string,
  receiptNo: number,
  text: string,
): Promise<string> {
  track("book_chapter_body", id);
  await db
    .prepare(
      "INSERT INTO book_chapter_body (id, book_chapter_id, receipt_no, section_text, " +
        "bencao_level, is_enable) VALUES (?, ?, ?, ?, '0', 1)",
    )
    .bind(id, chapterId, receiptNo, text)
    .run();
  return id;
}

async function seedFang(
  id: string,
  name: string,
  bookLegacyNo: number,
): Promise<string> {
  track("fang_yao", id);
  await db
    .prepare(
      "INSERT INTO fang_yao (id, fang_no, fang_name, fang_text, source_book_legacy_id, " +
        "source_fang_legacy_id, is_enable) VALUES (?, 1, ?, '测方文', ?, ?, 1)",
    )
    .bind(id, name, String(bookLegacyNo), `9${bookLegacyNo}`)
    .run();
  return id;
}

async function seedFangBody(
  id: string,
  fangYaoId: string,
  showName: string,
): Promise<string> {
  track("fang_yao_body", id);
  await db
    .prepare(
      "INSERT INTO fang_yao_body (id, fang_yao_id, position, show_name, is_enable) " +
        "VALUES (?, ?, 0, ?, 1)",
    )
    .bind(id, fangYaoId, showName)
    .run();
  return id;
}

async function seedZhongYao(id: string, name: string): Promise<string> {
  track("zhong_yao", id);
  await db
    .prepare(
      "INSERT INTO zhong_yao (id, zhong_yao_no, zhong_yao_name, zhong_yao_text, is_enable) " +
        "VALUES (?, 9901, ?, '测旧正文', 1)",
    )
    .bind(id, name)
    .run();
  return id;
}

/**
 * 一个可观察的缓存条目：`warm()` 走一次 `cachedAppResponse`，命中则不计数。
 * `loads` 因此等价于「这个键被清过几次」。
 */
function bucket(cacheName: string, keySuffix?: string) {
  let loads = 0;
  return {
    get loads(): number {
      return loads;
    },
    async warm(): Promise<void> {
      await cachedAppResponse(
        cacheName,
        async () => {
          loads += 1;
          return {probe: cacheName};
        },
        keySuffix,
      );
    },
  };
}

describe("后台写路径清 App 共享桶", () => {
  it("中药更新清中药目录与别名两桶", async () => {
    await seedZhongYao("tcmzy900001", "测本草甲");
    const zhongyao = bucket(APP_ZHONGYAO_CACHE);
    const alias = bucket(APP_YAO_ALIASES_CACHE);
    await zhongyao.warm();
    await alias.warm();

    await updateZhongYaoHandler(db, "tcmzy900001", {zhongYaoText: "测新正文"});

    await zhongyao.warm();
    await alias.warm();
    expect(zhongyao.loads).toBe(2);
    expect(alias.loads).toBe(2);
  });

  it("正文更新清该章正文两桶与中药两桶", async () => {
    await seedBookInfo(BOOK_ID);
    await seedChapter("tcmch900001", BOOK_NO, 9900001);
    await seedBody("tcmbdy900001", "tcmch900001", 90000001, "测旧条文");
    const content = bucket(APP_CHAPTER_CONTENT_CACHE, "tcmch900001:public");
    const zhongyao = bucket(APP_ZHONGYAO_CACHE);
    await content.warm();
    await zhongyao.warm();

    await updateBookChapterBodyHandler(db, "tcmbdy900001", {
      sectionText: "测新条文",
    });

    await content.warm();
    await zhongyao.warm();
    expect(content.loads).toBe(2);
    expect(zhongyao.loads).toBe(2);
  });

  it("正文新建清该章正文桶（本草正文同时清中药桶）", async () => {
    await seedBookInfo(BOOK_ID);
    await seedChapter("tcmch900002", BOOK_NO, 9900002);
    const content = bucket(APP_CHAPTER_CONTENT_CACHE, "tcmch900002:public");
    await content.warm();

    await createBookChapterBodyHandler(db, "tcmch900002", {
      sectionText: "测新增条文",
    });

    await content.warm();
    expect(content.loads).toBe(2);
  });

  it("方剂组成更新清所属书的方剂两桶", async () => {
    await seedBookInfo(BOOK_ID);
    await seedFang("tcmfang90001", "测方甲", BOOK_NO);
    await seedFangBody("tcmfbdy90001", "tcmfang90001", "测药甲");
    const fang = bucket(APP_BOOK_FANG_CACHE, `${BOOK_ID}:public`);
    await fang.warm();

    await updateFangYaoBodyHandler(db, "tcmfbdy90001", {amount: "五两"});

    await fang.warm();
    expect(fang.loads).toBe(2);
  });

  it("书本可见性变化清目录 / 章节 / 方剂 / 该书全部正文四类桶", async () => {
    // 会员书改成公开：公开档缓存里存的是「按访问门返回空」，不清会一直读到空。
    await seedBookInfo(BOOK_ID, {hotBook: 2});
    await seedChapter("tcmch900003", BOOK_NO, 9900003);
    await seedBody("tcmbdy900003", "tcmch900003", 90000003, "测条文");
    await seedFang("tcmfang90002", "测方乙", BOOK_NO);
    const nav = bucket(APP_NAV_CACHE, "public");
    const chapters = bucket(APP_BOOK_CHAPTERS_CACHE, `${BOOK_ID}:public`);
    const fang = bucket(APP_BOOK_FANG_CACHE, `${BOOK_ID}:public`);
    const content = bucket(APP_CHAPTER_CONTENT_CACHE, "tcmch900003:public");
    await nav.warm();
    await chapters.warm();
    await fang.warm();
    await content.warm();

    await updateBookInfoHandler(db, db, BOOK_ID, {hotBook: 0});

    await nav.warm();
    await chapters.warm();
    await fang.warm();
    await content.warm();
    expect(nav.loads).toBe(2);
    expect(chapters.loads).toBe(2);
    expect(fang.loads).toBe(2);
    expect(content.loads).toBe(2);
  });

  it("只改作者时清目录但不动正文桶（可见性没变）", async () => {
    await seedBookInfo(BOOK_ID);
    await seedChapter("tcmch900004", BOOK_NO, 9900004);
    await seedBody("tcmbdy900004", "tcmch900004", 90000004, "测条文");
    const nav = bucket(APP_NAV_CACHE, "public");
    const content = bucket(APP_CHAPTER_CONTENT_CACHE, "tcmch900004:public");
    await nav.warm();
    await content.warm();

    await updateBookInfoHandler(db, db, BOOK_ID, {author: "测作者"});

    await nav.warm();
    await content.warm();
    expect(nav.loads).toBe(2);
    expect(content.loads).toBe(1);
  });
});
