/**
 * TCM app-route wire-contract test (CI 可跑，不依赖 golden 抓取文件)。
 *
 * 覆盖 code-review 暴露的真实缺口：7 个内容端点 + GetTipsStyleConfig 此前只在
 * `tests/unit/tcm-golden.test.ts` 里被比对，而该组在 CI 因 golden 快照不入 git
 * 整组跳过，等同零覆盖。本测试直接命中 `src/pages/api/AppBookRequest/*`
 * 路由处理器（含新增的 `thirdPartyLogin`），锁定：
 *   - 各端点一律走 `{code:200, data, msg:"请求成功"}` 信封（与旧后端逐字节同形）。
 *     2026-10-16（ADR-0028 D4）：GetTipsStyleConfig 此前是唯一例外（故意发裸 `{styles}`），
 *     已改为同形 —— App 的声明 `HttpCallback<HttpData<…>>` 要信封，裸包实测解析失败。
 *
 * 数据用独立前缀 `rt*` 播种，afterEach 清理，与 tcm-app-reads.test.ts 互不干扰。
 */
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {env} from "cloudflare:workers";

import * as GetAliaZhongYao from "@/pages/api/AppBookRequest/GetAliaZhongYao";
import * as GetAllZhongYao from "@/pages/api/AppBookRequest/GetAllZhongYao";
import * as GetBookChapter from "@/pages/api/AppBookRequest/GetBookChapter";
import * as GetBookIdFang from "@/pages/api/AppBookRequest/GetBookIdFang";
import * as GetChapterContent from "@/pages/api/AppBookRequest/GetChapterContent";
import * as GetNav from "@/pages/api/AppBookRequest/GetNav";
import * as GetTipsStyleConfig from "@/pages/api/AppBookRequest/GetTipsStyleConfig";
import * as getAboutInfo from "@/pages/api/AppBookRequest/getAboutInfo";
import * as getPicCaptcha from "@/pages/api/AppBookRequest/getPicCaptcha";
import * as login from "@/pages/api/AppBookRequest/login";
import {workerCache} from "@/server/cache/worker-cache";

const db = env.FEED_DB;
const ORIGIN = "https://app.example.com";
/** `book_info.id`（11 位串）——wire 上的 `bookId` / `bookNo`。 */
const CH = "rtbook001";
/** `book_info.book_no`（netcore 数值书号）——《目录/正文/方剂》的 JOIN 键。 */
const BOOK_LEGACY_NO = 9900001;
const CHAP = "rtchap001";
const LINE = "rtline001";
const FANG = "rtfang001";
const FANG_LINE = "rtfangline01";
/** 分类直接用迁移种子里已有的分组 key（`settings.book_groups`，0172）。 */
const DIVISION = "shanghan";
const DIVISION_LABEL = "伤寒金匮";
/** 会员书用例专用：独立 id，避免撞上同文件早前用例写进的公开桶缓存。 */
const MEMBER_BOOK = "rtbook002";
const MEMBER_BOOK_NO = 9900002;
const MEMBER_CHAP = "rtchap002";

/** `{table, id}` 逆序删除：body → 主表，避免外键/唯一索引挡住清理。 */
const INSERTED: {table: string; id: string}[] = [];

function track(table: string, id: string): string {
  INSERTED.push({table, id});
  return id;
}

/**
 * 构造 Astro APIContext（仅路由实际用到的字段）；`as never` 让 tsc 放行。
 * `locals` 给空对象：GetNav 会读 `locals.appMember`（非会员走公开桶）。
 */
function ctx(path: string): never {
  return {locals: {}, url: new URL(ORIGIN + path)} as never;
}
/** 端点上下文：`appMember` 由鉴权写进 locals，端点据此选档（会员 / 公开）。 */
function ctxTier(path: string, appMember: boolean): never {
  return {locals: {appMember}, url: new URL(ORIGIN + path)} as never;
}
function ctxReq(path: string, init: RequestInit): never {
  return {request: new Request(ORIGIN + path, init)} as never;
}

/**
 * 播种一本书（`book_info`）。`book_no` 是 netcore 数值书号，目录/正文/方剂
 * 都靠它与 `source_book_legacy_id` JOIN，不是 `book_info.id`。
 */
async function seedBook(
  id: string,
  legacyNo: number,
  opts: {hotBook?: number; name?: string} = {},
): Promise<string> {
  track("book_info", id);
  await db
    .prepare(
      "INSERT INTO book_info (id, book_name, case_division, case_tag, book_no, " +
        "author, cheng_shu, image_url, hot_book, is_enable) " +
        "VALUES (?, ?, ?, '5', ?, '张仲景', '汉', 'Upload/a.jpg', ?, 1)",
    )
    .bind(id, opts.name ?? "伤寒金匮・(测)", DIVISION, String(legacyNo), opts.hotBook ?? 0)
    .run();
  return id;
}

async function seedChapter(
  id: string,
  legacyNo: number,
  chapterNo: number,
  section: number,
  header: string,
): Promise<string> {
  track("book_chapter", id);
  // `chapter_no` 全局唯一（0181），`chapter_section` 才是书内序号。
  await db
    .prepare(
      "INSERT INTO book_chapter (id, chapter_no, chapter_header, source_book_legacy_id, " +
        "chapter_section, is_enable) VALUES (?, ?, ?, ?, ?, 1)",
    )
    .bind(id, chapterNo, header, String(legacyNo), String(section))
    .run();
  return id;
}

async function seedBody(
  id: string,
  chapterId: string,
  receiptNo: number,
  text: string,
  opts: {note?: string | null; fangJi?: string | null} = {},
): Promise<string> {
  track("book_chapter_body", id);
  await db
    .prepare(
      "INSERT INTO book_chapter_body (id, book_chapter_id, receipt_no, section_text, " +
        "section_note, fang_ji, bencao_level, is_enable) VALUES (?, ?, ?, ?, ?, ?, '0', 1)",
    )
    .bind(id, chapterId, receiptNo, text, opts.note ?? null, opts.fangJi ?? null)
    .run();
  return id;
}

async function seedFang(
  id: string,
  legacyNo: number,
  fangNo: number,
  name: string,
  text: string,
  opts: {yaoCount?: number | null; drinkNum?: string | null; yaoList?: string; legacyId?: string} = {},
): Promise<string> {
  track("fang_yao", id);
  await db
    .prepare(
      "INSERT INTO fang_yao (id, fang_no, fang_name, fang_text, source_book_legacy_id, " +
        "source_fang_legacy_id, yao_list, fang_drink_num, yao_count, is_enable) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
    )
    .bind(
      id,
      fangNo,
      name,
      text,
      String(legacyNo),
      opts.legacyId ?? "880001",
      opts.yaoList ?? "",
      opts.drinkNum ?? null,
      opts.yaoCount ?? null,
    )
    .run();
  return id;
}

async function seedFangBody(
  id: string,
  fangId: string,
  position: number,
  showName: string,
  opts: {amount?: string | null; weight?: string | null; extraProcess?: string | null; yaoLegacyId?: string | null} = {},
): Promise<string> {
  track("fang_yao_body", id);
  await db
    .prepare(
      "INSERT INTO fang_yao_body (id, fang_yao_id, position, show_name, amount, weight, " +
        "extra_process, yao_legacy_id, is_enable) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
    )
    .bind(
      id,
      fangId,
      position,
      showName,
      opts.amount ?? null,
      opts.weight ?? null,
      opts.extraProcess ?? null,
      opts.yaoLegacyId ?? null,
    )
    .run();
  return id;
}

beforeEach(async () => {
  // ADR-0074：App 端点读 `book_info` / `book_chapter(+body)` / `fang_yao(+body)`，
  // 分类取迁移已播的 `settings.book_groups`（`shanghan`），不再造 `ext_category`。
  await seedBook(CH, BOOK_LEGACY_NO);
  await seedChapter(CHAP, BOOK_LEGACY_NO, 99000001, 1, "第一章");
  await seedBody(LINE, CHAP, 1, "$u{桂枝}", {note: "注", fangJi: "桂枝汤"});
  await seedFang(FANG, BOOK_LEGACY_NO, 1, "桂枝汤", "$f{桂枝汤}", {
    yaoCount: 5,
    drinkNum: "3",
    yaoList: "桂枝",
  });
  await seedFangBody(FANG_LINE, FANG, 1, "桂枝", {
    amount: "三两",
    weight: "300",
    extraProcess: "去皮",
    yaoLegacyId: "1001",
  });
});

afterEach(async () => {
  if (INSERTED.length === 0) return;
  // 逆序清理：正文 → 章节/方剂 → 表本体。
  for (const {table, id} of [...INSERTED].reverse()) {
    await db.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id).run();
  }
  INSERTED.length = 0;
});

async function bodyOf(res: Response): Promise<Record<string, unknown>> {
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

describe("TCM app route wire contract", () => {
  it("GetNav wraps the legacy envelope and groups books by category", async () => {
    const body = await bodyOf(await GetNav.GET(ctx("/api/AppBookRequest/GetNav")));
    expect(body.code).toBe(200);
    expect(body.msg).toBe("请求成功");
    expect(Array.isArray(body.data)).toBe(true);
    const cats = body.data as Array<{
      caseId: string;
      name: string;
      navList: Array<{bookNo: string}>;
    }>;
    // 分类来自 `settings.book_groups`，种子里这本测试书只落在 shanghan 组；
    // 种子书 hot_book 全为 1（不进公开档），所以组内只有我们这一本，
    // `caseId`（组内第一本书的 id）就是 CH。
    const cat = cats.find((c) => c.name === DIVISION_LABEL);
    expect(cat).toBeDefined();
    expect(cat!.caseId).toBe(CH);
    expect(cat!.navList.some((b) => b.bookNo === CH)).toBe(true);
  });

  it("GetBookChapter wraps envelope and returns 11-char signatureId", async () => {
    const body = await bodyOf(
      await GetBookChapter.GET(ctx(`/api/AppBookRequest/GetBookChapter?bookId=${CH}`)),
    );
    expect(body.code).toBe(200);
    const rows = body.data as Array<{bookId: string; signatureId: string}>;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0]!.bookId).toBe(CH);
    expect(rows[0]!.signatureId).toBe(CHAP);
  });

  it("GetChapterContent wraps envelope and returns section list", async () => {
    const body = await bodyOf(
      await GetChapterContent.GET(ctx(`/api/AppBookRequest/GetChapterContent?chapterId=${CHAP}`)),
    );
    expect(body.code).toBe(200);
    const outer = (body.data as Array<{signatureId: string; data: unknown[]}>)[0]!;
    expect(outer.signatureId).toBe(CHAP);
    expect(Array.isArray(outer.data)).toBe(true);
    expect(outer.data.length).toBeGreaterThanOrEqual(1);
  });

  it("GetBookIdFang wraps envelope and returns composition detail", async () => {
    const body = await bodyOf(
      await GetBookIdFang.GET(ctx(`/api/AppBookRequest/GetBookIdFang?bookId=${CH}`)),
    );
    expect(body.code).toBe(200);
    const rows = body.data as Array<{
      id: string;
      yaoCount: number | null;
      drinkNum: number | null;
      standardYaoList: Array<{weight: string | null; amount: string | null}>;
    }>;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    // ADR-0074 起 wire 逐字节照 netcore：方剂主键是小写 `id`（源 FangYao 主键
    // 数值串，取 `source_fang_legacy_id`），`yaoCount` 是 JSON 数字。
    // 旧断言写的是 `ID === "0"`（本方在书内的 0-based 序号）与字符串 "5"，
    // 那是切换前的形状。
    expect(rows[0]!.id).toBe("880001");
    expect(rows[0]!.yaoCount).toBe(5);
    expect(rows[0]!.drinkNum).toBe(3);
    expect(rows[0]!.standardYaoList[0]!.weight).toBe("300");
    expect(rows[0]!.standardYaoList[0]!.amount).toBe("三两");
  });

  it("会员书：公开档端点读不到，会员档端点能读到（接线到 locals.appMember）", async () => {
    // 会员书：`book_info.hot_book = 2`（0 公开 / 1 隐藏 / 2 会员，ADR-0044）。
    await seedBook(MEMBER_BOOK, MEMBER_BOOK_NO, {hotBook: 2, name: "会员书(测)"});
    await seedChapter(MEMBER_CHAP, MEMBER_BOOK_NO, 99000002, 1, "会员章");
    await seedBody("rtline002", MEMBER_CHAP, 1, "会员条文");

    const chaptersOf = async (appMember: boolean) => {
      const body = await bodyOf(await GetBookChapter.GET(ctxTier(
        `/api/AppBookRequest/GetBookChapter?bookId=${MEMBER_BOOK}`,
        appMember,
      )));
      return body.data as Array<{bookNo: string}>;
    };
    expect(await chaptersOf(false)).toEqual([]);
    expect((await chaptersOf(true)).length).toBeGreaterThan(0);

    const contentOf = async (appMember: boolean) => {
      const body = await bodyOf(await GetChapterContent.GET(ctxTier(
        `/api/AppBookRequest/GetChapterContent?chapterId=${MEMBER_CHAP}`,
        appMember,
      )));
      return body.data as unknown[];
    };
    expect(await contentOf(false)).toEqual([]);
    expect((await contentOf(true)).length).toBeGreaterThan(0);
  });

  it("GetAllZhongYao / GetAliaZhongYao return envelope + array data", async () => {
    for (const route of [GetAllZhongYao, GetAliaZhongYao]) {
      const body = await bodyOf(await route.GET(ctx("/api/AppBookRequest/x")));
      expect(body.code).toBe(200);
      expect(Array.isArray(body.data)).toBe(true);
    }
  });

  // GetAllMingCi 现已加服务端纵深防御（需 `app:mingci:view`），单独由
  // tests/worker/app-mingci-getall.test.ts 覆盖（含码 / 缺码 / 无凭证三类）。

  it("GetTipsStyleConfig wraps the envelope and carries a server version", async () => {
    // 2026-10-16（ADR-0028 D4）：本端点曾**故意**发裸 `{styles}` —— 旧注释称「App 用本地兜底、
    // RequestHandler 对非 HttpData 不做拆包」。但 App 的实际声明是 `HttpCallback<HttpData<…>>`
    // （要信封、会拆包），联调实测裸包 `Http request fail`。且 `enableStyleConfig` 长期为 false
    // ⇒ 历史上没有任何已发布 App 真正调用过它，没有在野消费者 ⇒ 改成与其余端点同形。
    const res = await GetTipsStyleConfig.GET(ctx("/api/AppBookRequest/GetTipsStyleConfig"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      code?: number;
      msg?: string;
      data?: {styles?: unknown[]; version?: number};
    };
    expect(body.code).toBe(200);
    expect(body.msg).toBe("请求成功");
    expect(Array.isArray(body.data?.styles)).toBe(true);
    expect(body.data!.styles!.length).toBeGreaterThanOrEqual(13);
    // 版本号 = MAX(updated_at_ms)，App 靠它判断手里的缓存是否最新（ADR-0028 D3）。
    expect(typeof body.data!.version).toBe("number");
  });

  it("GetTipsStyleConfig fails loudly instead of caching an empty catalogue", async () => {
    // 失败降级成空数组会被共享桶当成成功响应写进去（方案 4.6）：一次瞬时故障
    // 就让整只桶在整个 TTL 内持续吐空目录。这里把表改名制造真实 D1 错误。
    const key = new URL(
      "/app/style-config",
      "https://app-cache.microfeed.internal",
    );
    // 上一个用例已经写过桶；先删掉，才能确认失败路径没有回写。
    await workerCache().delete(key);
    await db
      .prepare(
        "ALTER TABLE ext_annotation_markers RENAME TO ext_annotation_markers_hidden",
      )
      .run();
    try {
      await expect(
        GetTipsStyleConfig.GET(ctx("/api/AppBookRequest/GetTipsStyleConfig")),
      ).rejects.toThrow(/no such table/u);
    } finally {
      await db
        .prepare(
          "ALTER TABLE ext_annotation_markers_hidden RENAME TO ext_annotation_markers",
        )
        .run();
    }
    expect(await workerCache().match(key)).toBeUndefined();
  });

  it("config endpoints (AboutInfo/PicCaptcha) wrap the envelope", async () => {
    for (const route of [getAboutInfo, getPicCaptcha]) {
      const body = await bodyOf(await route.GET(ctx("/api/AppBookRequest/x")));
      expect(body.code).toBe(200);
      expect(body.msg).toBe("请求成功");
      expect(body.data).toBeDefined();
    }
  });

  it("login route wraps the envelope and degrades missing input to a string payload", async () => {
    const body = await bodyOf(
      await login.POST(
        ctxReq("/api/AppBookRequest/login", {
          method: "POST",
          headers: {"content-type": "application/json"},
          body: JSON.stringify({}),
        }),
      ),
    );
    expect(body.code).toBe(200);
    expect(body.data).toBe("请检查账号密码");
  });
});
