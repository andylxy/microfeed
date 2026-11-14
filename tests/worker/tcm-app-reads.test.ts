import {afterEach, describe, expect, it} from "vitest";
import {env} from "cloudflare:workers";

import {
  getAppAllTerms,
  getAppAllYao,
  getAppBookChapters,
  getAppBookFang,
  getAppChapterContent,
  getAppNav,
  getAppStyleConfig,
  getDerivedYaoAliases,
} from "@/server/tcm/reads";

const db = env.FEED_DB;

// 数据源已切到独立模块表（方案 `.tasks/2026-11-10-app-endpoint-data-source-switch-plan.md`
// 阶段 B）：读函数只碰 `book_info` / `book_chapter(+body)` / `fang_yao(+body)` /
// `ming_ci` / `zhong_yao` / `yao_alia`，不再触碰 `items` / `channels` / `ext_category`。
//
// 测试库会把 migrations 里的种子全部应用（10 本典籍书 / 445 章 / 8,066 条正文 /
// 172 味药 / 17 条名词 / 804 方），所以两套断言分开写：
//  1. **真实种子断言**（不造数据）：直接锁 golden 口径（601 味、341 别名、17 名词），
//     这类用例一旦迁移种子改坏立刻红。
//  2. **自造数据断言**：书号用 9900001..9900003 这类真实数据里不存在的段，名称带
//     `测` 前缀，断言只看自己造的那几行，不假设全表只有自己。
const BOOK_ID = "tcmbook00001";
const BOOK_NO = 9900001;
const MEMBER_BOOK_ID = "tcmmember001";
const MEMBER_BOOK_NO = 9900002;
const DELETED_BOOK_ID = "tcmdeleted01";
const DELETED_BOOK_NO = 9900003;
const INSERTED: {table: string; id: string}[] = [];

afterEach(async () => {
  if (INSERTED.length === 0) return;
  // 逆序清理：body → chapter / fang_body → fang → 表本体。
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
  opts: {hotBook?: number; division?: string; deleted?: boolean; no?: number; caseTag?: string} = {},
): Promise<string> {
  track("book_info", id);
  await db
    .prepare(
      "INSERT INTO book_info (id, book_name, case_division, case_tag, book_no, " +
        "author, cheng_shu, image_url, hot_book, is_enable, deleted_at) " +
        "VALUES (?, ?, ?, ?, ?, '张仲景', '汉', 'Upload/a.jpg', ?, 1, ?)",
    )
    .bind(
      id,
      id === BOOK_ID ? "伤寒金匮・(测)" : id === MEMBER_BOOK_ID ? "会员书(测)" : "已删书(测)",
      opts.division ?? "shanghan",
      opts.caseTag ?? "5",
      String(opts.no ?? BOOK_NO),
      opts.hotBook ?? 0,
      opts.deleted ? "2026-01-01 00:00:00" : null,
    )
    .run();
  return id;
}

async function seedChapter(
  id: string,
  bookLegacyNo: number,
  section: number,
  header: string,
  chapterNo: number = section,
): Promise<string> {
  track("book_chapter", id);
  // `chapter_no` 是全局 UNIQUE（0181 的 book_chapter_no_unique），与
  // `chapter_section`（每本书内自己的序号）不是一回事：多本书出现同一 section
  // 时，chapter_no 必须另给值，否则撞唯一索引。
  await db
    .prepare(
      "INSERT INTO book_chapter (id, chapter_no, chapter_header, " +
        "source_book_legacy_id, chapter_section, is_enable) VALUES (?, ?, ?, ?, ?, 1)",
    )
    .bind(id, chapterNo, header, String(bookLegacyNo), String(section))
    .run();
  return id;
}

async function seedBody(
  id: string,
  chapterId: string,
  receiptNo: number,
  text: string,
  opts: {note?: string | null; fangJi?: string | null; bencaoName?: string | null; bieMing?: string | null} = {},
): Promise<string> {
  track("book_chapter_body", id);
  await db
    .prepare(
      "INSERT INTO book_chapter_body (id, book_chapter_id, receipt_no, section_text, " +
        "section_note, fang_ji, bencao_yao_name, bie_ming, bencao_level, is_enable) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, '0', 1)",
    )
    .bind(
      id,
      chapterId,
      receiptNo,
      text,
      opts.note ?? null,
      opts.fangJi ?? null,
      opts.bencaoName ?? null,
      opts.bieMing ?? null,
    )
    .run();
  return id;
}

async function seedZhongYao(
  id: string,
  no: number,
  name: string,
  text: string,
  list = "",
): Promise<string> {
  track("zhong_yao", id);
  await db
    .prepare(
      "INSERT INTO zhong_yao (id, zhong_yao_no, zhong_yao_name, zhong_yao_text, " +
        "zhong_yao_list, is_enable) VALUES (?, ?, ?, ?, ?, 1)",
    )
    .bind(id, no, name, text, list)
    .run();
  return id;
}

async function seedYaoAlia(
  id: string,
  no: number,
  bieMing: string,
  name: string,
): Promise<string> {
  track("yao_alia", id);
  await db
    .prepare(
      "INSERT INTO yao_alia (id, yao_alia_no, yao_alia_bie_ming, yao_alia_name, is_enable) " +
        "VALUES (?, ?, ?, ?, 1)",
    )
    .bind(id, no, bieMing, name)
    .run();
  return id;
}

async function seedMingCi(
  id: string,
  no: number,
  name: string,
  text: string,
  opts: {list?: string; image?: string | null} = {},
): Promise<string> {
  track("ming_ci", id);
  await db
    .prepare(
      "INSERT INTO ming_ci (id, ming_ci_no, ming_ci_name, ming_ci_text, ming_ci_list, " +
        "show_image, ming_ci_type, is_enable) VALUES (?, ?, ?, ?, ?, ?, 'yilI', 1)",
    )
    .bind(id, no, name, text, opts.list ?? "", opts.image ?? null)
    .run();
  return id;
}

async function seedFang(
  id: string,
  fangNo: number,
  name: string,
  text: string,
  bookLegacyNo: number,
  opts: {yaoList?: string; drinkNum?: string | null; yaoCount?: number | null; legacyId?: string} = {},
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
      String(bookLegacyNo),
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
  opts: {
    amount?: string | null;
    weight?: string | null;
    extraProcess?: string | null;
    yaoLegacyId?: string | null;
  } = {},
): Promise<string> {
  track("fang_yao_body", id);
  await db
    .prepare(
      "INSERT INTO fang_yao_body (id, fang_yao_id, position, show_name, amount, " +
        "weight, extra_process, yao_legacy_id, is_enable) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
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

describe("TCM app read functions（新模块表数据源）", () => {
  it("GetAllZhongYao 真实种子：601 味，经疏首建/同名合并按 netcore 原算法拼接", async () => {
    const yao = await getAppAllYao(db);
    expect(yao).toHaveLength(601);
    const names = new Set(yao.map((y) => y.name));
    // 数据漂移的 3 行（丹砂/石钟乳/空青）不在 netcore 的经疏处理序里，必须缺席。
    expect(names.has("丹砂")).toBe(false);

    // 首建形态：2 空格缩进 + `$u{名}` + CRLF + `$q{《神农本草经疏》}` + 4 空格 + 标题行。
    // 0199 把 section_note 合并进 section_text 并清空注释列，title 现在是
    // 「标题 + \n + 原注释」，故标题行后的分隔从 CRLF 变成单个 \n；注释全文仍在
    // title 里，内容不丢（本地真库实测 400105314 = "14、铁锈\n      $x{味甘}…"）。
    const tieXiu = yao.find((y) => y.name === "铁锈");
    expect(tieXiu?.text.startsWith("  $u{铁锈}\r\n$q{《神农本草经疏》}    14、铁锈\n")).toBe(true);

    // 同名合并形态：基线正文之后空行接 `$q{《神农本草经疏》}`（无缩进、无四空格）。
    // 同上，标题行后的 \r\n\r\n 变成 \n；原注释全文仍接在标题行下方。
    const guiZhi = yao.find((y) => y.name === "桂枝");
    expect(guiZhi?.text.startsWith("2、$u{桂枝}\n")).toBe(true);
    expect(guiZhi?.text).toContain("\r\n\r\n$q{《神农本草经疏》}1、桂枝,桂\n");
  });

  it("GetAliaZhongYao 真实种子：派生 341 对（golden 口径），另 1 条空正名被响应层过滤", async () => {
    const derived = await getDerivedYaoAliases(db);
    const pairs = [...derived].filter(([, name]) => name !== "");
    expect(derived.size).toBe(342);
    expect(pairs).toHaveLength(341);
  });

  it("GetAllMingCi 真实种子：17 条，id 为 1-based 序号串、imageUrl 取 show_image", async () => {
    const terms = await getAppAllTerms(db);
    expect(terms.map((t) => t.id)).toEqual(
      Array.from({length: terms.length}, (_, i) => String(i + 1)),
    );
    const liuQiTu = terms[0]!;
    expect(liuQiTu.name).toBe("六气图");
    expect(liuQiTu.imageUrl).toBe("Upload/Images/2024-11-14/hid4oOJCpnXmR0k6wFhPqEIRu3zzdcDj.png");
  });

  it("GetBookChapter 只列本书章、bookId 回显、chapterSection 数值化、signatureId 是新表 id", async () => {
    await seedBookInfo(BOOK_ID);
    const ch1 = await seedChapter("tcmchapter01", BOOK_NO, 99000001, "伤寒杂病论序(张机序)");
    await seedChapter("tcmchapter02", BOOK_NO, 99000002, "辨太阳病脉证并治");
    // 另一本书的同名章（同 section、同标题）不应串进来（书号不同）。
    await seedBookInfo(MEMBER_BOOK_ID, {no: MEMBER_BOOK_NO, hotBook: 2});
    await seedChapter(
      "tcmchapter09",
      MEMBER_BOOK_NO,
      99000001,
      "伤寒杂病论序(张机序)",
      99000009,
    );

    const chapters = await getAppBookChapters(db, BOOK_ID);
    expect(chapters).toHaveLength(2);
    expect(chapters[0]!.bookId).toBe(BOOK_ID);
    expect(chapters[0]!.chapterHeader).toBe("伤寒杂病论序(张机序)");
    expect(chapters[0]!.signatureId).toBe(ch1);
    // `chapter_section` 是 TEXT 列，取回来是字符串，wire 上必须是数字。
    expect(chapters[0]!.chapterSection).toBe(99000001);
    expect(chapters[1]!.chapterSection).toBe(99000002);
    // 未知书 → 空数组
    expect(await getAppBookChapters(db, "nobook0001")).toEqual([]);
  });

  it("GetChapterContent 行序按 receipt_no、行 id=receipt_no 串、text 原始字节", async () => {
    await seedBookInfo(BOOK_ID);
    const ch = await seedChapter("tcmchapter01", BOOK_NO, 99000001, "辨太阳病脉证并治");
    await seedBody("tcmline0002", ch, 9900000102, "  第二条正文\n换行保留。", {});
    await seedBody("tcmline0001", ch, 9900000101, "       论曰：余每览越人入虢之诊。", {
      note: "注",
      fangJi: "桂枝汤",
    });

    const content = await getAppChapterContent(db, ch);
    expect(content).toHaveLength(1);
    expect(content[0]!.header).toBe("辨太阳病脉证并治");
    expect(content[0]!.signatureId).toBe(ch);
    expect(content[0]!.section).toBe(99000001);
    expect(content[0]!.data).toHaveLength(2);
    // 行序按 receipt_no（插入顺序打乱也照此排）。
    expect(content[0]!.data[0]!.id).toBe("9900000101");
    expect(content[0]!.data[0]!.signatureId).toBe("9900000101");
    // text 原样（前导空格、换行逐字节保留，不走 HTML 反转）。
    expect(content[0]!.data[0]!.text).toBe("       论曰：余每览越人入虢之诊。");
    expect(content[0]!.data[1]!.text).toBe("  第二条正文\n换行保留。");
    expect(content[0]!.data[0]!.fangList).toEqual(["桂枝汤"]);
    expect(content[0]!.data[0]!.height).toBe(0);
    // 公开档：附注置空（ADR-0044 内容门）；sectionvideo 恒 null（新表无此列）。
    expect(content[0]!.data[0]!.note).toBeNull();
    expect(content[0]!.data[0]!.sectionvideo).toBeNull();
    // signature = MD5(UTF8(text))
    expect(content[0]!.data[0]!.signature).toBe("D32955BD56FF1CC534427C32DE3EDC2A");
    // 未知章节 → 空数组而非 404
    expect(await getAppChapterContent(db, "nope")).toEqual([]);
  });

  it("GetChapterContent 会员档照发 note 与视频位（视频恒 null）", async () => {
    await seedBookInfo(BOOK_ID);
    const ch = await seedChapter("tcmchapter01", BOOK_NO, 99000001, "篇");
    await seedBody("tcmline0001", ch, 9900000101, "正文", {note: "注"});

    const mem = await getAppChapterContent(db, ch, "member");
    expect(mem[0]!.data[0]!.note).toBe("注");
    expect(mem[0]!.data[0]!.sectionvideo).toBeNull();
  });

  it("GetChapterContent 公开档读会员书返回空（访问门）", async () => {
    await seedBookInfo(MEMBER_BOOK_ID, {no: MEMBER_BOOK_NO, hotBook: 2});
    const ch = await seedChapter("tcmchapter09", MEMBER_BOOK_NO, 99000009, "会员篇");
    await seedBody("tcmline0009", ch, 9900000901, "会员正文", {});

    expect(await getAppChapterContent(db, ch)).toEqual([]);
    expect((await getAppChapterContent(db, ch, "member"))[0]!.data[0]!.text).toBe("会员正文");
  });

  it("GetNav 按 case_division 分组、hot_book 定会员门、软删排除、caseTag 取文本列", async () => {
    await seedBookInfo(BOOK_ID, {no: BOOK_NO, caseTag: "5"});
    await seedBookInfo(MEMBER_BOOK_ID, {hotBook: 2, no: MEMBER_BOOK_NO});
    await seedBookInfo(DELETED_BOOK_ID, {deleted: true, no: DELETED_BOOK_NO});

    const flat = (categories: Awaited<ReturnType<typeof getAppNav>>) =>
      categories.flatMap((c) => c.navList.map((b) => ({...b, group: c.name})));

    const pub = await getAppNav(db);
    const pubBook = flat(pub).find((b) => b.bookNo === BOOK_ID);
    expect(pubBook).toBeDefined();
    // 分类名取 `settings.book_groups[key].label`（种子：shanghan → 伤寒金匮）。
    expect(pubBook!.group).toBe("伤寒金匮");
    expect(pubBook!.bookName).toBe("伤寒金匮・(测)");
    expect(pubBook!.author).toBe("张仲景");
    expect(pubBook!.chengShu).toBe("汉");
    expect(pubBook!.caseTag).toBe(5);
    expect(pubBook!.desc).toBeNull();
    expect(pubBook!.chapterCount).toBe(0);
    // 公开档：会员书与软删书都不出现。
    const pubNos = flat(pub).map((b) => b.bookNo);
    expect(pubNos).not.toContain(MEMBER_BOOK_ID);
    expect(pubNos).not.toContain(DELETED_BOOK_ID);

    const mem = flat(await getAppNav(db, "member")).map((b) => b.bookNo);
    expect(mem).toContain(BOOK_ID);
    expect(mem).toContain(MEMBER_BOOK_ID); // 会员档收录会员书
    expect(mem).not.toContain(DELETED_BOOK_ID); // 软删任何档都不收录
  });

  it("GetBookIdFang 返回一书方剂与组成：id 数值串、yaoCount/height/drinkNum 数值、组成行按 position", async () => {
    await seedBookInfo(BOOK_ID);
    const f1 = await seedFang("tcmfang0001", 1, "桂枝汤(测)", "$f{桂枝汤} 5味\n$u{桂枝}$w{三两。去皮}", BOOK_NO, {
      yaoList: "桂枝,芍药",
      drinkNum: "3",
      yaoCount: 5,
      legacyId: "880001",
    });
    await seedFang("tcmfang0002", 2, "无组成方(测)", "空方文", BOOK_NO, {
      legacyId: "880002",
      yaoCount: 0,
    });
    await seedFangBody("tcmbody0002", f1, 2, "芍药", {amount: "三两"});
    await seedFangBody("tcmbody0001", f1, 1, "桂枝", {
      amount: "三两",
      weight: "300",
      extraProcess: "去皮",
      yaoLegacyId: "17",
    });

    const fangs = await getAppBookFang(db, BOOK_ID);
    expect(fangs).toHaveLength(2);
    expect(fangs[0]!.id).toBe("880001"); // 源主键，数值串
    expect(fangs[0]!.name).toBe("桂枝汤(测)");
    expect(fangs[0]!.text).toBe("$f{桂枝汤} 5味\n$u{桂枝}$w{三两。去皮}");
    expect(fangs[0]!.yaoCount).toBe(5);
    expect(fangs[0]!.height).toBe(0);
    expect(fangs[0]!.drinkNum).toBe(3);
    expect(fangs[0]!.yaoList).toEqual(["桂枝", "芍药"]);
    expect(fangs[0]!.fangList).toEqual([]); // D5 定案：恒空数组
    expect(fangs[0]!.standardYaoList).toHaveLength(2);
    // 行序按 position（插入顺序打乱也照此排）。
    expect(fangs[0]!.standardYaoList[0]!.showName).toBe("桂枝");
    expect(fangs[0]!.standardYaoList[0]!.yaoID).toBe("17");
    expect(fangs[0]!.standardYaoList[0]!.weight).toBe("300");
    expect(fangs[0]!.standardYaoList[0]!.extraProcess).toBe("去皮");
    expect(fangs[0]!.standardYaoList[1]!.showName).toBe("芍药");
    // 源列为 NULL 的字段发 null（不压成空串，与旧后端一致）。
    expect(fangs[0]!.standardYaoList[1]!.weight).toBeNull();
    expect(fangs[0]!.standardYaoList[1]!.extraProcess).toBeNull();
    expect(fangs[0]!.standardYaoList[1]!.amount).toBe("三两");
    // 无组成方：standardYaoList 空数组、drinkNum null。
    expect(fangs[1]!.standardYaoList).toEqual([]);
    expect(fangs[1]!.yaoList).toEqual([]);
    expect(fangs[1]!.drinkNum).toBeNull();
    // 未知书 → 空
    expect(await getAppBookFang(db, "nobook0001")).toEqual([]);
  });

  it("GetBookIdFang 公开档读会员书返回空（访问门）", async () => {
    await seedBookInfo(MEMBER_BOOK_ID, {no: MEMBER_BOOK_NO, hotBook: 2});
    await seedFang("tcmfang0009", 1, "会员方", "文", MEMBER_BOOK_NO, {legacyId: "880009"});

    expect(await getAppBookFang(db, MEMBER_BOOK_ID)).toEqual([]);
    expect(await getAppBookFang(db, MEMBER_BOOK_ID, "member")).toHaveLength(1);
  });

  it("GetAliaZhongYao 三源合并：yao_alia → zhong_yao_list → bie_ming（后者覆盖）", async () => {
    await seedZhongYao("tcmzy000001", 9001, "测正名", "基线", "测词甲。测词乙");
    await seedYaoAlia("tcmalia001", 9001, "测别名", "测正名");
    await seedBookInfo(BOOK_ID);
    const ch = await seedChapter("tcmchapter01", BOOK_NO, 99000001, "篇");
    await seedBody("tcmline0001", ch, 9900000101, "条文", {bieMing: "测本草名,测本别名"});

    const aliases = await getDerivedYaoAliases(db);
    expect(aliases.get("测别名")).toBe("测正名"); // 源① yao_alia
    expect(aliases.get("测词甲")).toBe("测正名"); // 源② zhong_yao_list 切分
    expect(aliases.get("测词乙")).toBe("测正名");
    expect(aliases.get("测本别名")).toBe("测本草名"); // 源③ bie_ming：首段是正名
  });

  it("GetAliaZhongYao 同一别名三源冲突：后处理源覆盖先前源（①→②→③）", async () => {
    // 两个别名都同时出现在源① 与源②，正名各不相同：
    //  - 「测共别名」还出现在源③ → 最终取源③ 的正名（②→③ 覆盖）。
    //  - 「测共别名二」不在源③ → 最终取源② 的正名（①→② 覆盖）。
    // 这是 netcore 的合并语义：重复别名由后处理的源覆盖，两个覆盖边界各锁一条断言。
    await seedYaoAlia("tcmalia002", 9002, "测共别名", "测正名甲");
    await seedYaoAlia("tcmalia003", 9003, "测共别名二", "测正名甲");
    await seedZhongYao(
      "tcmzy000002",
      9002,
      "测正名乙",
      "基线乙",
      "测共别名。测共别名二",
    );
    await seedBookInfo(BOOK_ID);
    const ch = await seedChapter("tcmchapter02", BOOK_NO, 99000002, "篇");
    await seedBody("tcmline0002", ch, 9900000201, "条文", {
      bieMing: "测本草正名,测共别名",
    });

    const aliases = await getDerivedYaoAliases(db);
    expect(aliases.get("测共别名")).toBe("测本草正名"); // 源③ 压过源① 与源②
    expect(aliases.get("测共别名二")).toBe("测正名乙"); // 源② 压过源①
  });

  it("GetAllMingCi 自造种子：list 逗号切分、空 list 得空数组、text 原样", async () => {
    await seedMingCi("tcmterm0001", 9001, "测名词甲", "换行\n保留。", {list: "测一,测二"});
    await seedMingCi("tcmterm0002", 9002, "测名词乙", "正文", {list: ""});

    const terms = await getAppAllTerms(db);
    const t1 = terms.find((t) => t.name === "测名词甲")!;
    expect(t1.mingCiList).toEqual(["测一", "测二"]);
    expect(t1.text).toBe("换行\n保留。");
    expect(t1.imageUrl).toBeNull();
    // id 恒为「列表下标 + 1」的字符串，与 netcore 序号口径一致。
    expect(t1.id).toBe(String(terms.indexOf(t1) + 1));
    const t2 = terms.find((t) => t.name === "测名词乙")!;
    expect(t2.mingCiList).toEqual([]);
  });

  it("GetTipsStyleConfig style list carries colours and link types", async () => {
    const styles = await getAppStyleConfig(db);
    expect(styles.length).toBeGreaterThanOrEqual(13);
    const byCode = new Map(styles.map((s) => [s.marker, s]));
    expect(byCode.get("u")?.linkType).toBe(1);
    expect(byCode.get("f")?.linkType).toBe(2);
    expect(byCode.get("g")?.linkType).toBe(3);
    expect(byCode.get("w")?.isSmallFont).toBe(true);
    // 0110 aligned $w with the source app's Color.GREEN (was the softer #1CB55C).
    expect(byCode.get("w")?.color).toBe("#00FF00");
    // 0109 turned the renderer's hard-coded 0.7 into data; every seed row carries
    // the column default, so nothing renders differently until it is edited.
    expect(byCode.get("w")?.smallFontScale).toBe(0.7);
    expect(byCode.get("f")?.smallFontScale).toBe(0.7);
  });
});
