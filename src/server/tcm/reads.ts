/**
 * Read functions backing the mobile-app endpoints (`/api/AppBookRequest/*`).
 *
 * Spec: `.scratch/tcm-import/spec.md` §6（响应形状与旧 .NET 后端逐字段一致）与
 * §16.3（每条查询都走索引）。**id 值不是本项目 11 位 id**：条文行用 `receipt_no`
 * 数字串、方剂用源主键数值串、名词用 1-based 下标（App 侧 `int` 反序列化要求），
 * 只有章行沿用 `book_chapter.id` —— 逐接口对照见方案 §6。
 *
 * 数据源（ADR-0074，2026-11-10 切换）：全部读独立模块表——`book_info` /
 * `book_chapter(+body)` / `fang_yao(+body)` / `ming_ci` / `zhong_yao` / `yao_alia`，
 * 不再查 `items` / `channels` / `ext_category`。正文字段一律取表里的原始字节
 * （`section_text` / `fang_text` 存的就是 netcore 的 SectionText / FangText），
 * 因此没有 HTML 反转、没有换行归一。
 *
 * All endpoints are anonymous reads (the legacy actions were the app's own
 * contract); the middleware whitelists the `/api/AppBookRequest/` namespace.
 *
 * Marker text (`$u{桂枝}`) is returned RAW in `text`-like fields: the app
 * renders markers itself from the `GetTipsStyleConfig` catalogue; the PC web
 * shows them literally too (user decision 2026-09-28).
 */

import {DEFAULT_SMALL_FONT_SCALE} from "@/shared/TcmMarkers";
import {ZHONG_YAO_LIST_SPLIT_PATTERN as ALIAS_SPLIT_PATTERN} from "@/shared/ZhongYao";
import {
  JINGSHU_BODY_ORDER,
  JINGSHU_BOOK_NO,
  JINGSHU_DRIFT_RECEIPTS,
} from "./jingshu-body-order";
import {loadBookGroups} from "@/server/book-info/groups";

// 字段名与值类型照抄 netcore 真实 wire（golden 对齐 2026-11-10：全小驼峰、
// 数值字段一律 JSON 数字、空值发 null）。
export interface AppNavListItem {
  bookNo: string;
  imageUrl: string | null;
  bookName: string;
  chengShu: string | null;
  author: string | null;
  caseTag: number;
  desc: null;
  chapterCount: number;
}

export interface AppNavCategory {
  caseId: string;
  name: string;
  navList: AppNavListItem[];
}

export interface AppChapterEntry {
  bookId: string;
  chapterSection: number | null;
  chapterHeader: string;
  signatureId: string;
}

export interface AppChapterSection {
  id: string;
  text: string;
  note: string | null;
  sectionvideo: string | null;
  height: number;
  // 旧后端 Signature = MD5(UTF8(text))（数据变动即改变）；本项目用同一算法实时算出，
  // 与旧端逐字节一致（golden 验证 1/1）。signatureId 是旧字段名，值 = `receipt_no` 数字串。
  signature: string;
  signatureId: string;
  fangList: string[];
}

export interface AppChapterContent {
  section: number | null;
  header: string;
  // 字段名沿用旧后端（App 按 signatureId 定位/缓存章节内容）；值 = 章行 `book_chapter.id`
  // （`GetBookChapter.signatureId` 原样回传，App 端将把 long 改 String）。
  signatureId: string;
  data: AppChapterSection[];
}

export interface AppFangStandardYao {
  suffix: string | null;
  amount: string | null;
  // 源 FangYaoBody.YaoID（源 Yao 表主键数值；golden 4/4 命中 `yao_legacy_id`）。
  yaoID: string | null;
  weight: string | null;
  showName: string;
  extraProcess: string | null;
  // 结构对齐旧后端：signature = 该行全部内容字段的确定性 MD5（旧端存 FangBody.Signature，
  // 算法无法从 wire 反推，故用内容字段重算作为版本令牌）；
  // signatureId = 源 FangBody.SignatureId 雪花串（golden 33/33 命中）。
  signature: string;
  signatureId: string;
}

export interface AppFang {
  /**
   * netcore 9991 实测 golden（2026-11-10，`.scratch/app-wire-diff/`）：桂林古本(1001000)
   * 走小写 `id`（源 FangYao 主键数值）+ 数值 `yaoCount`/`height`/`drinkNum`。
   * microfeed 用 `source_fang_legacy_id`（源主键，9991 与导入 dump 有漂移，值豁免比对）。
   */
  yaoCount: number | null;
  height: number;
  name: string;
  id: string;
  drinkNum: number | null;
  text: string;
  // 结构对齐旧后端：signature = MD5(UTF8(text))（与旧端逐字节一致，golden 验证 315/315）；
  // signatureId = 源 FangYao.SignatureId 雪花串（golden 318/318 命中）。
  signature: string;
  signatureId: string;
  fangList: string[];
  yaoList: string[];
  standardYaoList: AppFangStandardYao[];
}

export interface AppZhongYao {
  name: string;
  text: string;
}

/** 旧后端 GetAllMingCi 响应形状（实测 golden）：小驼峰字段，mingCiList 按英文逗号劈成数组。 */
export interface AppMingCi {
  id: string;
  mingCiList: string[];
  name: string;
  imageUrl: string | null;
  text: string;
}

/** 标记样式目录条目（App 的 TipsTextRenderConfig 数据源）。 */
export interface AppStyleItem {
  marker: string;
  color: string;
  isSmallFont: boolean;
  smallFontScale: number;
  linkType: number;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * 旧后端数值字段（`chapterSection` / `section` / `yaoCount` …）的还原。
 *
 * 新表里这些列都是 `VARCHAR`（`book_chapter.chapter_section` 保真源
 * `ChapterSection`，跨书异构），D1 取回来是字符串；旧后端 wire 上是 JSON 数字。
 * 两种形态都收，非数值串（空串 / `''` / 非数字）一律 null。
 */
function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** 空串 / null / undefined → null（旧后端对空文本字段发 null）。 */
function textOrNull(value: unknown): string | null {
  const s = str(value);
  return s === "" ? null : s;
}

/**
 * 逗号分隔列 → 数组：空串 → `[]`，其余按 **ASCII 逗号** 切。
 *
 * `fang_ji` / `yao_list` / `ming_ci_list` 三列都是旧端 `Split(',')` 的口径；
 * 全角标点只出现在 `bie_ming` / `zhong_yao_list` 这类别名源里，那几个走
 * `ALIAS_SPLIT_PATTERN`。把两种切分符混用会改变 wire，故这里不加宽。
 */
function splitCsv(value: unknown): string[] {
  const text = str(value);
  return text.trim() === "" ? [] : text.split(",");
}


/**
 * 同步 MD5（RFC 1321），输出 32 位大写十六进制。
 *
 * 旧 .NET 后端把 `Signature = MD5(UTF8(text))` 作为每条记录的内容签名，
 * 并在每次新增/修改数据时重算（用户实锤：netcore 数据变动 → signature 改变）。
 * 移动端据此按 `signatureId` 缓存、用 `signature` 判断内容是否过期（类 ETag）。
 * 已对 golden wire 数据验证：315/315 方剂 + 全部条文 的 signature 均等于 MD5(text)。
 *
 * Cloudflare Workers 的 Web Crypto 不支持 MD5，故这里自带纯 JS 实现（按字节算，
 * 输入先经 TextEncoder 转 UTF-8，与旧后端字节一致）。
 */
export function md5(input: string): string {
  const msg = new TextEncoder().encode(input);
  const msgLen = msg.length;
  const bitLenLo = (msgLen * 8) >>> 0;
  const bitLenHi = Math.floor((msgLen * 8) / 0x100000000) >>> 0;
  const totalBlocks = Math.ceil((msgLen + 1 + 8) / 64);
  const buf = new Uint8Array(totalBlocks * 64);
  buf.set(msg);
  buf[msgLen] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(totalBlocks * 64 - 8, bitLenLo, true);
  view.setUint32(totalBlocks * 64 - 4, bitLenHi, true);

  // 64 个 K 常数（标准 MD5 表，硬编码避免 Math.sin 精度差异）。
  const K = new Uint32Array([
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a,
    0xa8304613, 0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
    0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340,
    0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8,
    0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
    0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
    0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92,
    0xffeff47d, 0x85845dd1, 0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
    0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
  ]);
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4,
    11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6,
    10, 15, 21,
  ];

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);

  for (let block = 0; block < totalBlocks; block++) {
    const off = block * 64;
    for (let i = 0; i < 16; i++) M[i] = view.getUint32(off + i * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number, g: number;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + (K[i] as number) + (M[g] as number)) >>> 0;
      const rot = ((F << (S[i] as number)) | (F >>> (32 - (S[i] as number)))) >>> 0;
      A = D; D = C; C = B; B = (B + rot) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }
  const hex = (v: number): string => {
    const n = v >>> 0;
    return (
      ((n & 0xff).toString(16).padStart(2, "0") +
        ((n >>> 8) & 0xff).toString(16).padStart(2, "0") +
        ((n >>> 16) & 0xff).toString(16).padStart(2, "0") +
        ((n >>> 24) & 0xff).toString(16).padStart(2, "0"))
    );
  };
  return (hex(a0) + hex(b0) + hex(c0) + hex(d0)).toUpperCase();
}

/**
 * §9 防御性降级：读函数正常返回值；D1 异常时降级为空值（数组返回 []、Map 返回空 Map）并留痕，
 * 避免 App 端因未知异常崩。未知 id 已在各函数内返回 []（不报 404）。
 */
async function withEmpty<T>(label: string, op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (e) {
    console.error(`[tcm-reads] ${label} 读取失败，降级为空值:`, e);
    return [] as unknown as T;
  }
}

/**
 * 与 {@link withEmpty} 的差别只在失败处理：读取失败留痕后就地抛出。
 *
 * 走共享缓存的读取（getAppNav / getAppBookChapters）用这一支：失败降级成空值
 * 会被 `cachedAppResponse` 当成成功响应写进共享缓存（1~24 小时，按桶而定），
 * 一次瞬时故障会让整只桶持续吐空；抛出的失败既不进缓存、也不再读库，调用方
 * （端点）把 500 交还给 App，由 App 按既有失败路径保留旧快照。
 */
async function withRethrow<T>(label: string, op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (e) {
    console.error(`[tcm-reads] ${label} 读取失败:`, e);
    throw e;
  }
}

/** 源 WorkInfo.Case 存的是字符串数字；App 按 caseTag 区分行为（1/2/3 隐方药页、5=伤寒显单位页）。 */
function caseTagOf(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 目录受众档位：会员与公开各一档。同一个值同时决定收录哪些状态、以及端点用哪只
 * 缓存桶，两处不会各自推一遍。
 */
export type AppNavTier = "member" | "public";

/**
 * 由鉴权算出的会员标记推导档位：`true` → 会员档，其余（含未登录 / undefined）→ 公开档。
 * 四个 App 端点各自算一次，抽到这里保证映射只有一处，改判定时不会漏某个端点。
 */
export function tierFromAppMember(appMember: boolean | undefined): AppNavTier {
  return appMember === true ? "member" : "public";
}

/**
 * 分类 → 该分类下可见的书——数据源切到 `book_info` + `settings.book_groups`（D1 定案）。
 *
 * `tier` 由调用方的会员标记决定（`locals.appMember`）：
 *   - `member`：收录公开(0)与会员(2)；
 *   - `public`：只收录公开(0)。
 * 软删（`deleted_at` 非空）任何档都不收录——已软删的容器书（中药/名词）由此排除。
 * 分类名取 `book_groups[key].label`，组序按 `book_groups[].sort`；组内书按 `book_no`。
 * `bookNo` = `book_info.id`（11 位串，App 兼容形态）；`caseId` = 该组**第一本书**的
 * `bookNo`（netcore `CaseId` 同口径；组内书目变动时它会跟着变，App 只把它当列表 key）。
 */
export async function getAppNav(
  db: D1Database,
  tier: AppNavTier = "public",
): Promise<AppNavCategory[]> {
  // 失败抛出而非降级空值：本函数的结果进 `nav` 档共享缓存（默认 1 小时），
  // 空值会被当成成功响应写入缓存（见 withRethrow）。
  return withRethrow("getAppNav", async () => {
    const groups = await loadBookGroups(db);
    if (groups.length === 0) return [];
    // tier 双口径：公开档只收 hot_book=0，会员档收 0 与 2（隐藏 1 两档都不收）。
    const hotValues = tier === "member" ? [0, 2] : [0];
    const placeholders = hotValues.map(() => "?").join(", ");
    const {results} = await db
      .prepare(
        "SELECT id, book_no, book_name, author, cheng_shu, image_url, case_tag, case_division " +
          "FROM book_info " +
          `WHERE deleted_at IS NULL AND hot_book IN (${placeholders}) ` +
          "ORDER BY book_no, id",
      )
      .bind(...hotValues)
      .all();
    const byDivision = new Map<string, AppNavCategory>();
    for (const row of results ?? []) {
      const division = String(row.case_division ?? "");
      if (!groups.some((g) => g.key === division)) continue; // 不在 book_groups 清单里的分组不进导航。
      let category = byDivision.get(division);
      if (!category) {
        const group = groups.find((g) => g.key === division)!;
        category = {caseId: "", name: group.label, navList: []};
        byDivision.set(division, category);
      }
      category.navList.push({
        bookNo: String(row.id),
        imageUrl: textOrNull(row.image_url),
        bookName: String(row.book_name ?? ""),
        chengShu: textOrNull(row.cheng_shu),
        author: textOrNull(row.author),
        caseTag: caseTagOf(row.case_tag),
        // 旧后端 GenBookTabNav 把这两项注释掉了（恒 null/0），照抄
        desc: null,
        chapterCount: 0,
      });
    }
    // 输出组序按 book_groups.sort；caseId 取该组第一本书 id（11 位串，App 列表 key 形态）。
    const out: AppNavCategory[] = [];
    for (const group of groups) {
      const category = byDivision.get(group.key);
      if (!category || category.navList.length === 0) continue;
      category.caseId = category.navList[0]!.bookNo;
      out.push(category);
    }
    return out;
  });
}

/**
 * 这本书是否只对会员开放（`book_info.hot_book = 2`）。
 * 数据源切换后的会员门（ADR-0044）：0 公开 / 1 隐藏 / 2 会员。
 */
async function bookIsMemberOnly(db: D1Database, bookId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT hot_book FROM book_info WHERE id = ? AND deleted_at IS NULL")
    .bind(bookId)
    .first<{hot_book: number | null}>();
  return Number(row?.hot_book) === 2;
}

/**
 * 一本书的目录——数据源切到 `book_chapter`（按 `source_book_legacy_id` = `book_no`）。
 *
 * 排序键 `chapter_no`（INTEGER）：`chapter_section` 只是源 `ChapterSection` 的保真副本，
 * 列类型是 VARCHAR，按它排序会把「10」排在「2」前面，App 目录整本错位。web 前台
 * `listVolumesByBook` 同样用 `chapter_no`，两端口径一致。
 *
 * 不筛 `is_enable`：前台 web 目录（`listVolumesByBook`）与卷正文（`getVolumeWithSections`）
 * 都只挡软删，不挡 `is_enable`。App 曾按源 .NET 的 `Status.ENABLE` 复刻这条过滤，结果
 * 源数据里 102 行 `is_enable = 0` 的卷在 App 整本消失（神农本草经疏 79 卷只剩 2 卷、
 * 金匮要略・(人纪) 25 卷全空），与 web 不一致；此处对齐 web。
 *
 * 公开档请求会员书时返回空目录：会员门与正文接口同一口径，避免「目录看不到、
 * 正文却读得到」。一次主键查 `book_info.hot_book` 判断；该端点有 24h 缓存，只在
 * 未命中时多这一行读取。
 */
export async function getAppBookChapters(
  db: D1Database,
  bookId: string,
  tier: AppNavTier = "public",
): Promise<AppChapterEntry[]> {
  // 失败抛出而非降级空值：本函数的结果进 24h 共享缓存（见 withRethrow）。
  return withRethrow("getAppBookChapters", async () => {
    if (tier !== "member" && await bookIsMemberOnly(db, bookId)) return [];
    const {results} = await db
      // d1scan:ignore 单本书目录 ORDER BY chapter_no：TEMP B-TREE 只排该书章节（单书上界 81 行，实测 0.02ms），小表排序不值得为它加索引；结果进 24h 共享缓存。
      .prepare(
        "SELECT bc.id, bc.chapter_section, bc.chapter_header " +
          "FROM book_chapter bc " +
          "JOIN book_info bi ON bi.book_no = bc.source_book_legacy_id " +
          "WHERE bi.id = ? AND bi.deleted_at IS NULL AND bc.deleted_at IS NULL " +
          "ORDER BY bc.chapter_no, bc.id",
      )
      .bind(bookId)
      .all();
    return (results ?? []).map((row) => ({
      bookId: bookId,
      chapterSection: toNumber(row.chapter_section),
      chapterHeader: String(row.chapter_header ?? ""),
      signatureId: String(row.id),
    }));
  });
}

/**
 * 一个篇章的逐条条文（unlisted 条文对 App 可读；deleted 除外）。
 *
 * 两层门，判定维度不同（[ADR-0044](docs/novel-cms/adr/0044-app-member-tier.md)）：
 * 1. **访问门（按书本状态）**：会员书（`hot_book=2`）只对会员档放行，公开档请求
 *    返回空数组——决定「能不能读这本书」。
 * 2. **内容门（按调用方会员档）**：附注（`note`）与视频讲解（`sectionvideo`）
 *    是 App 端会员权益——会员档照发原始值，公开档置空（`null`，与「没有附注」
 *    的表示一致）。
 *
 * 档位来自鉴权时算出的会员标记（`locals.appMember`，与权限码同一趟查询），
 * 本函数不查角色；书本状态由 `JOIN book_info` 同语句取回，不增往返。
 *
 * ⚠ App 本地缓存穿透（ADR-0044「后果」节）：App 按 signatureId 把章节正文存进
 * GreenDAO 且下载后永不重拉——公开档缓存过的空附注版本，用户开通会员后不会
 * 自动刷新；改动前已下载的版本也会继续带附注。服务端只保证新下载正确门控。
 */
export async function getAppChapterContent(
  db: D1Database,
  chapterId: string,
  tier: AppNavTier = "public",
): Promise<AppChapterContent[]> {
  return withRethrow("getAppChapterContent", async () => {
    // 章行定位：`book_chapter.id`（GetBookChapter 的 signatureId 原样回传）。
    const chapterRow = await db
      .prepare(
        "SELECT bc.chapter_section AS section, bc.chapter_header AS header, " +
          "bi.hot_book AS hotBook " +
          "FROM book_chapter bc " +
          "JOIN book_info bi ON bi.book_no = bc.source_book_legacy_id " +
          "WHERE bc.id = ? AND bc.deleted_at IS NULL AND bi.deleted_at IS NULL",
      )
      .bind(chapterId)
      .first<{section: unknown; header: string | null; hotBook: number | null}>();
    if (!chapterRow) return [];
    // 访问门：会员书（hot_book=2）只对会员档放行（ADR-0044）。
    if (tier !== "member" && Number(chapterRow.hotBook) === 2) {
      return [];
    }
    const {results} = await db
      .prepare(
        "SELECT receipt_no, section_text, section_note, fang_ji FROM book_chapter_body " +
          "WHERE book_chapter_id = ? AND deleted_at IS NULL " +
          "ORDER BY receipt_no, id",
      )
      .bind(chapterId)
      .all();
    // 附注是会员权益（内容门，ADR-0044）：会员档照发原始值，公开档置空。
    // sectionvideo 恒 null（D2 定案：新表无视频列，netcore 数据亦全空）。
    const withExtras = tier === "member";
    const sections = (results ?? []).map((row) => {
      // 行 id/signatureId = ReceiptNo 数字串（netcore wire 形态，App int 兼容）。
      const receipt = String(row.receipt_no);
      const text = String(row.section_text ?? "");
      return {
        id: receipt,
        // 纯文本原始字节，不走 HTML 反转。
        text,
        note: withExtras ? textOrNull(row.section_note) : null,
        sectionvideo: null,
        height: 0,
        // 旧后端 Signature = MD5(UTF8(text))，数据变动即改变 → 移动端据此判断条文过期。
        signature: md5(text),
        signatureId: receipt,
        fangList: splitCsv(row.fang_ji),
      };
    });
    return [
      {
        section: toNumber(chapterRow.section),
        header: String(chapterRow.header ?? ""),
        signatureId: chapterId,
        data: sections,
      },
    ];
  });
}

/**
 * 一本书（`book_info.id`）下的全部方剂，含组成明细——数据源切到 `fang_yao` +
 * `fang_yao_body`（ADR-0065）。
 *
 * wire 形态（netcore 9991 实测 golden `.scratch/app-wire-diff/nc_GetBookIdFang_1001000.json`）：
 *  - `id` = 源 FangYao 主键（数字型；microfeed 用 `source_fang_legacy_id`，9991 库
 *    与导入 dump 有漂移，golden 比对豁免 id 值、只比数值形态——App 端 int 兼容）；
 *  - `signatureId` = `fang_yao.signature_id`（源雪花串，318/318 命中 golden）；
 *  - `yaoCount` = `yao_count` 列（迁移 0195 建列 / 0196 从 dump 回填，318/318 命中 golden）；
 *  - `height` = 0（数值）、`drinkNum` = 数值（`fang_drink_num` 转 Number，空→null）；
 *  - `signature` = md5(text)；`text`/`yaoList` 原始字节原样；`fangList` 恒 `[]`（D5）；
 *  - `standardYaoList[]`：行序按 `position`；`yaoID` = `yao_legacy_id`（源 YaoId 数字，
 *    golden 4/4 命中）；`signatureId` = `fang_yao_body.signature_id`（源雪花串，33/33 命中）；
 *    `signature` = 内容字段确定性 MD5（旧端存 FangBody.Signature 算法不可逆，以内容哈希
 *    作版本令牌——App 只比不等性）。
 *
 * netcore `AllFang` 不过滤 `IsEnable`（329/329 含 enable=0 行），切源后同样不筛。
 * 公开档请求会员书（`hot_book=2`）返回空（ADR-0044 访问门）。
 *
 * 组成行按方逐条查（329 方 = 329 次往返）：D1 单语句绑定参数上限 100，一次 `IN (...)`
 * 装不下整本书的方 id，分批取反而多一层分片代码；本端点结果进 24h 共享桶，命中后不读库。
 */
export async function getAppBookFang(
  db: D1Database,
  bookId: string,
  tier: AppNavTier = "public",
): Promise<AppFang[]> {
  return withRethrow("getAppBookFang", async () => {
    const bookRow = await db
      .prepare("SELECT book_no, hot_book FROM book_info WHERE id = ? AND deleted_at IS NULL")
      .bind(bookId)
      .first<{book_no: number | string | null; hot_book: number | null}>();
    if (!bookRow) return [];
    if (tier !== "member" && Number(bookRow.hot_book) === 2) {
      return [];
    }
    const {results} = await db
      .prepare(
        "SELECT id, source_fang_legacy_id, fang_name, fang_text, yao_list, fang_drink_num, " +
          "yao_count, signature_id " +
          "FROM fang_yao WHERE source_book_legacy_id = ? AND deleted_at IS NULL " +
          "ORDER BY fang_no, id",
      )
      .bind(String(bookRow.book_no))
      .all();
    const out: AppFang[] = [];
    for (const row of results ?? []) {
      const text = String(row.fang_text ?? "");
      const fangId = String(row.id);
      const bodyRows = await db
        .prepare(
          "SELECT position, show_name, amount, weight, extra_process, yao_legacy_id, signature_id " +
            "FROM fang_yao_body WHERE fang_yao_id = ? AND deleted_at IS NULL " +
            "ORDER BY position, id",
        )
        .bind(fangId)
        .all();
      const standardYaoList = (bodyRows.results ?? []).map((b) => {
        const weightRaw = b.weight;
        const weightStr = weightRaw === null || weightRaw === undefined ? "" : String(weightRaw);
        const weight = weightStr === "" ? null : weightStr;
        const suffix: string | null = null; // 源 FangBody.Suffix 列未导入（golden 全 null）。
        // 源列可空（`Amount` 7 行 / `ExtraProcess` 120 行为 NULL），旧后端发 null；
        // 这里透传 NULL 而不是压成空串（golden 逐字段对齐）。
        const amount = b.amount === null || b.amount === undefined ? null : String(b.amount);
        const extraProcess =
          b.extra_process === null || b.extra_process === undefined ? null : String(b.extra_process);
        const yaoIdRaw = b.yao_legacy_id;
        const yaoNumeric = yaoIdRaw === null || yaoIdRaw === undefined || String(yaoIdRaw) === ""
          ? null
          : String(Number(yaoIdRaw));
        return {
          suffix,
          amount,
          yaoID: yaoNumeric,
          weight,
          showName: String(b.show_name ?? ""),
          extraProcess,
          signature: md5(
            [
              suffix,
              amount,
              yaoIdRaw === null || yaoIdRaw === undefined ? null : String(yaoIdRaw),
              weight,
              String(b.show_name ?? ""),
              extraProcess,
            ]
              .map((v) => (v === null ? "" : String(v)))
              .join("|"),
          ),
          signatureId:
            b.signature_id === null || b.signature_id === undefined
              ? ""
              : String(b.signature_id),
        };
      });
      const drinkRaw = row.fang_drink_num;
      const drinkNum =
        drinkRaw === null || drinkRaw === undefined || String(drinkRaw).trim() === ""
          ? null
          : Number(drinkRaw);
      out.push({
        yaoCount: row.yao_count === null || row.yao_count === undefined ? null : Number(row.yao_count),
        height: 0,
        name: String(row.fang_name ?? ""),
        id: row.source_fang_legacy_id === null || row.source_fang_legacy_id === undefined
          ? ""
          : String(Number(row.source_fang_legacy_id)),
        drinkNum,
        text,
        signature: md5(text),
        signatureId:
          row.signature_id === null || row.signature_id === undefined
            ? ""
            : String(row.signature_id),
        fangList: [],
        yaoList: splitCsv(row.yao_list),
        standardYaoList,
      });
    }
    return out;
  });
}

/**
 * 全部中药——复刻 netcore `GetAllZhongYao`（`ZhongYaoService.HandleBookChapterBody`
 * 原算法，2026-11-10 从 netcore 9991 真实 wire 抓包 + 重放验证 601/601 逐字节一致，
 * 见 `.scratch/app-wire-diff/`）。
 *
 * 数据源：`zhong_yao`（172 基线，本经+别录）+ 《神农本草经疏》的 `book_chapter_body`
 * （`bencao_yao_name` 非空行，正文在 `section_note`、标题行在 `section_text`，
 * 两者都保留原始字节）。
 *
 * 行源定位：`book_no = JINGSHU_BOOK_NO`（netcore `CaseTag == BookConst.CASE_TAG`
 * 命中的唯一一本）。不能用 `case_division='bencao'`——该分组另有「神农本草经・(人纪)」
 * 385 行有名 body，并进来会多出药味；也不用 receipt_no 区间，那串数字是源主键分配的
 * 历史巧合。3 行 golden 漂移（丹砂/石钟乳/空青）在 SQL 里显式排除。
 *
 * 合并规则（NL = `\r\n`，逐字节照抄 netcore）：
 *  - 172 基线：`text = zhong_yao_text`。
 *  - 遍历经疏 body：药名 = `bencao_yao_name`。
 *    - **首建**（名字不在结果里）：
 *      `"  $u{名}" + NL + "$q{《神农本草经疏》}    " + section_text + NL + section_note`
 *    - **同名合并**（名字已在）：
 *      `+= NL + NL + "$q{《神农本草经疏》}" + section_text + NL + NL + section_note`
 *
 * 结果恒为 601 味（172 + 429 个经疏首建名）——「首建 vs 合并」由 body 处理顺序
 * 自然分流，无需按药名的静态名单（旧 429 锚点 `JINGSHU_ONLY_YAO_NAMES` 已退役）。
 *
 * 顺序是这个接口唯一不可推导的部分：netcore 的 body 查询没有 ORDER BY，返回的是源表
 * 主键序，所以遍历顺序由 `JINGSHU_BODY_ORDER` 承载。清单外的有名行直接抛错要求重新
 * 生成清单——静默跳过等于悄悄少一味药。
 */
export async function getAppAllYao(db: D1Database): Promise<AppZhongYao[]> {
  return withRethrow("getAppAllYao", async () => {
    const NL = "\r\n";
    const state = new Map<string, string>();

    // 172 基线（本经+别录）。
    const baseline = await db
      // d1scan:ignore 全部中药 172 基线全序读（ORDER BY zhong_yao_no）：表仅 172 行，走 zhong_yao_no_unique 索引全扫即最优计划——免表扫+外排、补索引无收益（同 zhong-yao/store.ts 看板）；结果进 24h 共享缓存，实测 1.17ms。
      .prepare(
        "SELECT zhong_yao_name, zhong_yao_text FROM zhong_yao " +
          "WHERE deleted_at IS NULL ORDER BY zhong_yao_no, id",
      )
      .all();
    for (const row of baseline.results ?? []) {
      const name = String(row.zhong_yao_name ?? "");
      if (name !== "") state.set(name, String(row.zhong_yao_text ?? ""));
    }

    // 经疏药条：一本书、排除 3 行 golden 漂移、行级与书级软删都挡住。
    const driftPlaceholders = JINGSHU_DRIFT_RECEIPTS.map(() => "?").join(", ");
    const bodies = await db
      .prepare(
        "SELECT b.receipt_no AS rn, b.bencao_yao_name AS name, b.section_text AS title, " +
          "b.section_note AS note " +
          "FROM book_chapter_body b " +
          "JOIN book_chapter bc ON bc.id = b.book_chapter_id " +
          "JOIN book_info bi ON bi.book_no = bc.source_book_legacy_id " +
          "WHERE b.deleted_at IS NULL AND bc.deleted_at IS NULL AND bi.deleted_at IS NULL " +
          "AND bi.book_no = ? " +
          `AND b.receipt_no NOT IN (${driftPlaceholders}) ` +
          "AND b.bencao_yao_name IS NOT NULL AND b.bencao_yao_name != ''",
      )
      .bind(JINGSHU_BOOK_NO, ...JINGSHU_DRIFT_RECEIPTS)
      .all();
    const byReceipt = new Map<number, {name: string; title: string; note: string}>();
    for (const row of bodies.results ?? []) {
      byReceipt.set(Number(row.rn), {
        name: String(row.name ?? ""),
        title: String(row.title ?? ""),
        note: row.note === null || row.note === undefined ? "" : String(row.note),
      });
    }

    const ordered: Array<{name: string; title: string; note: string}> = [];
    for (const rn of JINGSHU_BODY_ORDER) {
      const row = byReceipt.get(rn);
      if (row === undefined) continue;
      byReceipt.delete(rn);
      ordered.push(row);
    }
    if (byReceipt.size > 0) {
      const unexpected = [...byReceipt.keys()].sort((a, b) => a - b);
      throw new Error(
        `[tcm-reads] 经疏 body 有 ${unexpected.length} 行不在 JINGSHU_BODY_ORDER 清单内：` +
          `${unexpected.join(", ")}。新增本草药条后须重新生成 ` +
          "src/server/tcm/jingshu-body-order.ts（生成方式见该文件头）。",
      );
    }

    for (const {name, title, note} of ordered) {
      const prev = state.get(name);
      if (prev === undefined) {
        // 首建：4 空格缩进标题 + 单换行接正文。
        state.set(
          name,
          "  $u{" + name + "}" + NL + "$q{《神农本草经疏》}    " + title + NL + note,
        );
      } else {
        // 同名合并：无缩进标题 + 前后各一空行。
        state.set(
          name,
          prev + NL + NL + "$q{《神农本草经疏》}" + title + NL + NL + note,
        );
      }
    }

    return [...state].map(([name, text]) => ({name, text}));
  });
}

// 切分符见顶部 import（`@/shared/ZhongYao` 的 `ZHONG_YAO_LIST_SPLIT_PATTERN`，
// 与后台 store 共用同一份）。

/**
 * 纯「导入派生」别名——照抄 netcore 三源合并（重复别名后者覆盖前者，处理顺序一致）：
 * ① `yao_alia` 表（手工别名层）→ {别名, 正名}；
 * ② `zhong_yao.zhong_yao_list` 切分，每 token → 药名；
 * ③ `book_chapter_body.bie_ming` 切分，result[0]=正名，其余为别名。
 * 本函数不叠加任何后台覆盖或隐藏指令，App 端点直接消费三源结果。
 * 与 netcore golden（341 对）逐字节全等（`.scratch/app-wire-diff/`，顺序不敏感已验证）。
 */
export async function getDerivedYaoAliases(
  db: D1Database,
): Promise<Map<string, string>> {
  // 重抛而非降级（ADR-0049 D1）：本函数的合并结果进 24h 别名共享桶
  // （GetAliaZhongYao），D1 故障被吞成空 Map 会让空响应写桶 24h。
  return withRethrow("getDerivedYaoAliases", async () => {
    const merged = new Map<string, string>();
    const add = (bieming: string, name: string) => {
      if (bieming !== "") merged.set(bieming, name);
    };
    // 源①：手工别名层 `yao_alia`。
    const aliaRows = await db
      .prepare(
        "SELECT yao_alia_bie_ming, yao_alia_name FROM yao_alia " +
          "WHERE deleted_at IS NULL AND is_enable = 1 ORDER BY yao_alia_no, id",
      )
      .all();
    for (const row of aliaRows.results ?? []) {
      add(String(row.yao_alia_bie_ming ?? ""), String(row.yao_alia_name ?? ""));
    }
    // 源②：`zhong_yao.zhong_yao_list` 切分，每 token → 正名。
    const zyRows = await db
      // d1scan:ignore 全部中药别名源②：有意读全表 zhong_yao（172 行）建别名映射，WHERE deleted_at 不收窄、加索引无收益；实测 0.08ms，结果进 24h 别名共享缓存。
      .prepare(
        "SELECT zhong_yao_name, zhong_yao_list FROM zhong_yao WHERE deleted_at IS NULL",
      )
      .all();
    for (const row of zyRows.results ?? []) {
      const name = String(row.zhong_yao_name ?? "");
      for (const token of str(row.zhong_yao_list).trim().split(ALIAS_SPLIT_PATTERN)) {
        add(token, name);
      }
    }
    // 源③：`book_chapter_body.bie_ming` 切分（result[0]=正名，其余为别名）。
    // 顺序不敏感（对 golden 已验证三种排序均 341 全等），这里取 receipt_no 稳定序；
    // 软删的书/章不进别名表——已删内容的别名不该继续出现在 App 的别名索引里。
    const bodyRows = await db
      // d1scan:ignore 全部中药别名源③ bie_ming：TEMP B-TREE 只排 bie_ming 非空的 930 行（全表 8066），输入受「有别名」天然约束、结果顺序不敏感（对 golden 已验证三种排序均 341 全等），实测 5.84ms；结果进 24h 共享缓存。
      .prepare(
        "SELECT bie_ming FROM book_chapter_body b " +
          "JOIN book_chapter bc ON bc.id = b.book_chapter_id " +
          "JOIN book_info bi ON bi.book_no = bc.source_book_legacy_id " +
          "WHERE b.deleted_at IS NULL AND bc.deleted_at IS NULL AND bi.deleted_at IS NULL " +
          "AND b.bie_ming IS NOT NULL AND b.bie_ming != '' " +
          "ORDER BY b.receipt_no, b.id",
      )
      .all();
    for (const row of bodyRows.results ?? []) {
      const parts = str(row.bie_ming).split(ALIAS_SPLIT_PATTERN);
      if (parts.length > 1) {
        const canonical = parts[0] ?? "";
        for (let i = 1; i < parts.length; i++) add(parts[i] as string, canonical);
      }
    }
    return merged;
  });
}

/**
 * 全部名词解释——数据源切到独立 `ming_ci` 表（17 条，与 netcore golden 逐字段一致）。
 *
 * netcore 下发名词 `id` 为 1-based 序号的数值字符串（"1".."17"）。移动端
 * MingCi.Id 在模型里是 int 类型，Gson 的 IntegerTypeAdapter 只能解析数值字符串，
 * 11 位 microfeed id 会让其抛 NumberFormatException。这里改用列表下标（1-based）
 * 对齐 netcore；`ming_ci` 按 `ming_ci_no` 排序，下标与 netcore 序号一致。
 */
export async function getAppAllTerms(db: D1Database): Promise<AppMingCi[]> {
  return withEmpty("getAppAllTerms", async () => {
    const {results} = await db
      .prepare(
        "SELECT ming_ci_name, ming_ci_text, ming_ci_list, show_image FROM ming_ci " +
          "WHERE deleted_at IS NULL AND is_enable = 1 " +
          "ORDER BY ming_ci_no, id",
      )
      .all();
    return (results ?? []).map((row, index) => ({
      id: String(index + 1),
      mingCiList: splitCsv(row.ming_ci_list),
      name: String(row.ming_ci_name ?? ""),
      // 源 `ShowImage` 原样下发（17 条里 2 条有图）；空 → null，与旧后端一致。
      imageUrl: textOrNull(row.show_image),
      // 纯文本原始字节，不走 HTML 反转。
      text: String(row.ming_ci_text ?? ""),
    }));
  });
}

/** 标记样式目录（App 的 TipsTextRenderConfig 数据源）。 */
export async function getAppStyleConfig(
  db: D1Database,
): Promise<Array<AppStyleItem>> {
  // 走共享桶（方案 4.6）：失败降级成空数组会被写进桶，一次瞬时故障让 App
  // 最长一个 TTL 都拿不到样式目录。失败就地抛出，端点交还 500、不写桶。
  return withRethrow("getAppStyleConfig", async () => {
    const {results} = await db
      .prepare(
        // `title` 刻意不选：它只是后台表格与编辑器工具栏的 UI 标签，
        // 从不进渲染器。
        "SELECT code, color, small_font, small_font_scale, link_type " +
          "FROM ext_annotation_markers " +
          "ORDER BY sort_order",
      )
      .all();
    return (results ?? []).map((row) => ({
      marker: String(row.code),
      color: String(row.color ?? "#808080"),
      isSmallFont: row.small_font === 1,
      // Rows written before 0109 carry the column default (0.7), which is
      // exactly what the renderer used to hard-code.
      smallFontScale: Number(row.small_font_scale ?? DEFAULT_SMALL_FONT_SCALE),
      linkType: Number(row.link_type ?? 0),
    }));
  });
}
