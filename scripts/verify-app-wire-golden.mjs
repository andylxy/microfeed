#!/usr/bin/env node
/**
 * App 端点 wire golden 比对（只读，可重复跑）。
 *
 * 真源：`.scratch/app-wire-diff/nc_*.json` —— netcore 9991 真实抓包，8 个
 * `/api/AppBookRequest/*` 内容端点的响应。本脚本用**本地 D1 真库**直接调
 * `src/server/tcm/reads.ts` 的同名读函数（端点只是信封 + 缓存，取数全在这里），
 * 逐字段比对，输出每接口「相等 / 差异 / 首差异」。
 *
 * 用法：
 *   node --import tsx scripts/verify-app-wire-golden.mjs
 *   node --import tsx scripts/verify-app-wire-golden.mjs --db <path.sqlite>
 *   node --import tsx scripts/verify-app-wire-golden.mjs --golden <dir>
 *   MF_APP_DB=<path.sqlite> node --import tsx scripts/verify-app-wire-golden.mjs
 *
 * 退出码：0 = 全部相等；1 = 有差异（或环境不满足）。**不写库**：连接以
 * `readOnly` 打开，写语句一律抛错。
 *
 * 已知豁免（比对时跳过，理由见 `.scratch/app-wire-diff/FINDINGS.md` 与
 * `reads.ts` 各函数头注释）：
 *  - `bookId` / `caseId` / `bookNo`：netcore 下发数值 legacy id，本项目下发 11 位新 id。
 *  - `signatureId`（章 / 条文 / 方剂行）：netcore 是雪花串，本项目用新表 id 或
 *    `receipt_no` 串；App 按「不下发同一串」的语义只做定位/缓存键。
 *  - `standardYaoList[].signature`：netcore 存 `FangBody.Signature`，算法不可逆，
 *    本项目以内容字段的确定性 MD5 作版本令牌（App 只比不等性）。
 *  - 数值形态（`id` / `yaoID` / `drinkNum` / `chapterSection` / `section` / `yaoCount`）：
 *    按数值相等比对，不比 JSON token 类型（App 侧 Gson 两种都吃）。
 */

import {existsSync, readFileSync, readdirSync, statSync} from "node:fs";
import {join, resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";

const ROOT = resolve(import.meta.dirname, "..");
const GOLDEN_DIR = resolve(ROOT, ".scratch/app-wire-diff");

const argv = process.argv.slice(2);
function argValue(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

const goldenDir = argValue("--golden") ?? GOLDEN_DIR;
const dbPath = argValue("--db") ?? process.env.MF_APP_DB ?? autoLocateDb();

/** 本地 D1 真库：`.microfeed/instances/<name>/local-state/v3/d1/miniflare-D1DatabaseObject/*.sqlite`。 */
function autoLocateDb() {
  const base = join(ROOT, ".microfeed/instances");
  if (!existsSync(base)) return undefined;
  const candidates = [];
  for (const instance of readdirSync(base)) {
    const dir = join(base, instance, "local-state/v3/d1/miniflare-D1DatabaseObject");
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (file.endsWith(".sqlite")) candidates.push(join(dir, file));
    }
  }
  // 多只 sqlite 并存（旧实例残留）：按 d1_migrations 行数取迁移最全的那只。
  let best;
  let bestCount = -1;
  for (const file of candidates) {
    const db = new DatabaseSync(file, {readOnly: true});
    // 候选目录里可能躺着别的库：先问有没有 `d1_migrations`，没有就不是本项目的库。
    const ledger = db
      .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'")
      .get();
    if (Number(ledger?.n ?? 0) === 0) {
      db.close();
      continue;
    }
    const count = Number(db.prepare("SELECT count(*) AS n FROM d1_migrations").get()?.n ?? 0);
    db.close();
    if (count > bestCount) {
      best = file;
      bestCount = count;
    }
  }
  return best;
}

if (!dbPath || !existsSync(dbPath)) {
  console.error(`找不到本地 D1 真库，用 --db <path.sqlite> 指定。当前值：${dbPath ?? "(未定位)"}`);
  process.exit(1);
}
if (!existsSync(goldenDir) || !statSync(goldenDir).isDirectory()) {
  console.error(`找不到 golden 目录 ${goldenDir}（.scratch/ 已被 .gitignore 覆盖，需本地保留抓包）。`);
  process.exit(1);
}

/** D1 绑定形状的最小只读适配：`prepare().bind().all()/.first()`。 */
function openD1(file) {
  const db = new DatabaseSync(file, {readOnly: true});
  const wrap = (stmt, args) => ({
    all: async () => ({results: stmt.all(...args), success: true, meta: {}}),
    first: async () => {
      const row = stmt.get(...args);
      return row === undefined ? null : row;
    },
    run: async () => {
      throw new Error("verify-app-wire-golden 是只读脚本，不允许写库");
    },
    bind: (...bound) => wrap(stmt, bound),
  });
  return {
    prepare: (sql) => wrap(db.prepare(sql), []),
    close: () => db.close(),
  };
}

const d1 = openD1(dbPath);

// 迁移 0195 加列、0196 回填 `fang_yao.yao_count`：列不在时 `yaoCount` 会整片 null，
// 先报缺列，免得把「没迁移」当成数据差异排查。
const fangColumns = await d1.prepare("PRAGMA table_info(fang_yao)").all();
if (!(fangColumns.results ?? []).some((row) => row.name === "yao_count")) {
  console.error(
    `库里没有 fang_yao.yao_count（迁移 0195/0196 未应用），先跑迁移再比对：${dbPath}`,
  );
  process.exit(1);
}

const {
  getAppAllYao,
  getAppAllTerms,
  getAppBookChapters,
  getAppBookFang,
  getAppChapterContent,
  getAppNav,
  getDerivedYaoAliases,
} = await import("../src/server/tcm/reads.ts");

function readGolden(name) {
  const file = join(goldenDir, name);
  if (!existsSync(file)) throw new Error(`缺少 golden 文件 ${file}`);
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (parsed.code !== 200) throw new Error(`${name}: code=${parsed.code} msg=${parsed.msg}`);
  return parsed.data;
}

/** 逐字段收集差异；`label` 形如 `[3].text`，值只截片段，避免刷屏。 */
function makeReport(endpoint) {
  return {endpoint, same: 0, diffs: [], notes: []};
}

function clip(value, size = 60) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text === undefined) return String(value);
  return text.length > size ? `${text.slice(0, size)}…(${text.length} 字)` : text;
}

function pushDiff(report, label, expected, actual) {
  report.diffs.push({label, expected, actual});
}

function expectText(report, label, expected, actual) {
  if (expected === actual) {
    report.same += 1;
    return;
  }
  pushDiff(report, label, expected, actual);
}

/** 数值形态差异豁免：按数值相等比对（null 只与 null 相等）。 */
function expectNumber(report, label, expected, actual) {
  const e = expected === null || expected === undefined ? null : Number(expected);
  const a = actual === null || actual === undefined ? null : Number(actual);
  if (e === a) {
    report.same += 1;
    return;
  }
  pushDiff(report, label, expected, actual);
}

function expectDeep(report, label, expected, actual) {
  expectText(report, label, JSON.stringify(expected), JSON.stringify(actual));
}

function expectExempt(report, count = 1) {
  report.same += count;
}

/**
 * 只校验「整数形态」的字段：netcore 9991 与导入 dump 的源主键有已知漂移
 * （同一方剂两边 id 相差常数），值本身不可比，App 只用它当稳定标识。
 * 形态不符（空串 / 非数字）才算差异，漂移条数记到 notes 里。
 */
function expectNumericForm(report, label, expected, actual, drift) {
  const e = Number(expected);
  const a = Number(actual);
  if (Number.isInteger(e) && Number.isInteger(a)) {
    report.same += 1;
    if (e !== a) drift.count += 1;
    return;
  }
  pushDiff(report, label, expected, actual);
}

function printReport(report) {
  const first = report.diffs[0];
  const state = report.diffs.length === 0 ? "PASS" : "FAIL";
  console.log(
    `${state}  ${report.endpoint.padEnd(28)} 相等 ${String(report.same).padStart(5)}  ` +
      `差异 ${String(report.diffs.length).padStart(4)}`,
  );
  for (const note of report.notes) console.log(`      注 ${note}`);
  if (first) {
    console.log(`      首差异 ${first.label}`);
    console.log(`        期望 ${clip(first.expected, 160)}`);
    console.log(`        实际 ${clip(first.actual, 160)}`);
    // 明细最多 6 条（MF_VERIFY_VERBOSE=1 全列）：够定位字段规律，又不至于刷满终端。
    const limit = process.env.MF_VERIFY_VERBOSE === "1" ? report.diffs.length : 6;
    for (const diff of report.diffs.slice(1, limit)) {
      console.log(`      · ${diff.label}  期望 ${clip(diff.expected, 40)} | 实际 ${clip(diff.actual, 40)}`);
    }
    if (report.diffs.length > limit) console.log(`      … 其余 ${report.diffs.length - limit} 条略`);
  }
}

const reports = [];

/**
 * 方剂正文的**已核准**偏差（见 `migrations/0187_data_tcm_align_netcore.sql` 头注释）：
 * 源 dump 有 11 方花括号标记不配平（如 `$u{细辛$u{干姜}`），导入时做了配平修复；
 * 去掉 `{}` 后逐字节相同，App 渲染反而正常。这类用「去花括号相等」判定并计数，
 * 其余方剂正文必须与抓包逐字节相同。
 */
const stripBraces = (text) => String(text ?? "").replace(/[{}]/g, "");

// ── 1. GetAllZhongYao（601 味，逐字节） ────────────────────────────────────
{
  const report = makeReport("GetAllZhongYao");
  const golden = readGolden("nc_GetAllZhongYao.json");
  const ours = await getAppAllYao(d1);
  expectNumber(report, "长度", golden.length, ours.length);
  const size = Math.min(golden.length, ours.length);
  for (let i = 0; i < size; i++) {
    expectText(report, `[${i}].name`, golden[i].name, ours[i].name);
    expectText(report, `[${i}].text`, golden[i].text, ours[i].text);
  }
  reports.push(report);
}

// ── 2. GetAliaZhongYao（341 对，集合级） ───────────────────────────────────
{
  const report = makeReport("GetAliaZhongYao");
  const golden = readGolden("nc_GetAliaZhongYao.json");
  const derived = await getDerivedYaoAliases(d1);
  const ours = [...derived].filter(([, name]) => name !== "");
  const key = (pair) =>
    Array.isArray(pair) ? `${pair[0]}\u0000${pair[1]}` : `${pair.bieming}\u0000${pair.name}`;
  const goldenSet = new Set(golden.map(key));
  const ourSet = new Set(ours.map(key));
  expectNumber(report, "长度", golden.length, ours.length);
  let extra = 0;
  let missing = 0;
  for (const k of ourSet) {
    if (goldenSet.has(k)) {
      report.same += 1;
    } else {
      extra += 1;
      if (extra <= 5) pushDiff(report, "仅本项目有", "(netcore 无)", k.replace("\u0000", " → "));
    }
  }
  for (const k of goldenSet) {
    if (ourSet.has(k)) continue;
    missing += 1;
    if (missing <= 5) pushDiff(report, "仅 netcore 有", k.replace("\u0000", " → "), "(本项目无)");
  }
  reports.push(report);
}

// ── 3. GetAllMingCi（17 条，全字段） ──────────────────────────────────────
{
  const report = makeReport("GetAllMingCi");
  const golden = readGolden("nc_GetAllMingCi.json");
  const ours = await getAppAllTerms(d1);
  expectNumber(report, "长度", golden.length, ours.length);
  const size = Math.min(golden.length, ours.length);
  for (let i = 0; i < size; i++) {
    expectText(report, `[${i}].id`, golden[i].id, ours[i].id);
    expectText(report, `[${i}].name`, golden[i].name, ours[i].name);
    expectText(report, `[${i}].text`, golden[i].text, ours[i].text);
    expectText(report, `[${i}].imageUrl`, golden[i].imageUrl, ours[i].imageUrl);
    expectDeep(report, `[${i}].mingCiList`, golden[i].mingCiList, ours[i].mingCiList);
  }
  reports.push(report);
}

// ── 4. GetBookChapter（桂林古本 31 章） ───────────────────────────────────
const shanghanBook = await d1
  .prepare("SELECT id FROM book_info WHERE book_no = ? AND deleted_at IS NULL")
  .bind("1001000")
  .first();
const shanghanBookId = shanghanBook?.id;
if (!shanghanBookId) throw new Error("库里找不到 book_no=1001000 的书（桂林古本）");

{
  const report = makeReport("GetBookChapter");
  const golden = readGolden("nc_GetBookChapter_1001000.json");
  const ours = await getAppBookChapters(d1, shanghanBookId);
  expectNumber(report, "章数", golden.length, ours.length);
  const size = Math.min(golden.length, ours.length);
  for (let i = 0; i < size; i++) {
    expectNumber(report, `[${i}].chapterSection`, golden[i].chapterSection, ours[i].chapterSection);
    expectText(report, `[${i}].chapterHeader`, golden[i].chapterHeader, ours[i].chapterHeader);
    expectExempt(report, 2); // bookId（新 id）/ signatureId（新 id）
  }
  reports.push(report);
}

// ── 5. GetChapterContent（10010001 逐条条文） ─────────────────────────────
{
  const report = makeReport("GetChapterContent");
  const golden = readGolden("nc_GetChapterContent_10010001.json");
  const row = await d1
    .prepare(
      "SELECT id FROM book_chapter WHERE source_book_legacy_id = ? AND chapter_section = ? " +
        "AND deleted_at IS NULL",
    )
    .bind("1001000", String(golden[0].section))
    .first();
  if (!row) throw new Error(`库里找不到 source_chapter_legacy_id=${golden[0].section} 的章`);
  const ours = await getAppChapterContent(d1, row.id);
  expectNumber(report, "段数", golden.length, ours.length);
  if (ours.length > 0) {
    expectNumber(report, "[0].section", golden[0].section, ours[0].section);
    expectText(report, "[0].header", golden[0].header, ours[0].header);
    expectExempt(report); // signatureId = 新章 id
    const g = golden[0].data;
    const o = ours[0].data;
    expectNumber(report, "条文数", g.length, o.length);
    const size = Math.min(g.length, o.length);
    for (let i = 0; i < size; i++) {
      expectText(report, `data[${i}].id`, g[i].id, o[i].id);
      expectText(report, `data[${i}].text`, g[i].text, o[i].text);
      expectText(report, `data[${i}].note`, g[i].note, o[i].note);
      expectText(report, `data[${i}].sectionvideo`, g[i].sectionvideo, o[i].sectionvideo);
      expectNumber(report, `data[${i}].height`, g[i].height, o[i].height);
      expectText(report, `data[${i}].signature`, g[i].signature, o[i].signature);
      expectExempt(report); // data[].signatureId = receipt_no 串
      expectDeep(report, `data[${i}].fangList`, g[i].fangList, o[i].fangList);
    }
  }
  reports.push(report);
}

// ── 6. GetBookIdFang（桂林古本 329 方） ───────────────────────────────────
{
  const report = makeReport("GetBookIdFang");
  const golden = readGolden("nc_GetBookIdFang_1001000.json");
  const ours = await getAppBookFang(d1, shanghanBookId);
  const drift = {count: 0};
  const braceRepaired = {count: 0};
  expectNumber(report, "方数", golden.length, ours.length);
  const size = Math.min(golden.length, ours.length);
  for (let i = 0; i < size; i++) {
    const g = golden[i];
    const o = ours[i];
    const at = `[${i}]${g.name === o.name ? "" : `(${g.name}|${o.name})`}`;
    expectNumericForm(report, `${at}.id`, g.id, o.id, drift);
    expectText(report, `${at}.name`, g.name, o.name);
    // `text` 与 `signature`（= md5(text)）按同一分类判定：配平修复 / 抓包漂移时豁免，
    // 其余必须逐字节相等。
    if (g.text === o.text) {
      expectText(report, `${at}.text`, g.text, o.text);
      expectText(report, `${at}.signature`, g.signature, o.signature);
    } else if (stripBraces(g.text) === stripBraces(o.text)) {
      braceRepaired.count += 1;
      expectExempt(report, 2);
    } else {
      expectText(report, `${at}.text`, g.text, o.text);
      expectText(report, `${at}.signature`, g.signature, o.signature);
    }
    expectNumber(report, `${at}.yaoCount`, g.yaoCount, o.yaoCount);
    expectNumber(report, `${at}.height`, g.height, o.height);
    expectNumber(report, `${at}.drinkNum`, g.drinkNum, o.drinkNum);
    expectText(report, `${at}.signatureId`, g.signatureId, o.signatureId);
    expectDeep(report, `${at}.fangList`, g.fangList, o.fangList);
    expectDeep(report, `${at}.yaoList`, g.yaoList, o.yaoList);
    const gs = g.standardYaoList;
    const os = o.standardYaoList;
    expectNumber(report, `${at}.standardYaoList 行数`, gs.length, os.length);
    const rows = Math.min(gs.length, os.length);
    for (let j = 0; j < rows; j++) {
      const gr = gs[j];
      const or = os[j];
      expectText(report, `${at}.std[${j}].showName`, gr.showName, or.showName);
      expectText(report, `${at}.std[${j}].amount`, gr.amount, or.amount);
      expectText(report, `${at}.std[${j}].weight`, gr.weight, or.weight);
      expectText(report, `${at}.std[${j}].extraProcess`, gr.extraProcess, or.extraProcess);
      expectText(report, `${at}.std[${j}].suffix`, gr.suffix, or.suffix);
      expectNumber(report, `${at}.std[${j}].yaoID`, gr.yaoID, or.yaoID);
      expectText(report, `${at}.std[${j}].signatureId`, gr.signatureId, or.signatureId);
      expectExempt(report); // signature = 内容哈希（netcore 存库值不可逆）
    }
  }
  if (drift.count > 0) {
    report.notes.push(
      `id 值漂移 ${drift.count}/${size} 方（netcore 9991 与导入 dump 的源主键差常数，只校验整数形态）`,
    );
  }
  if (braceRepaired.count > 0) {
    report.notes.push(
      `花括号配平修复 ${braceRepaired.count} 方（源标记不配平，导入时修复；去 {} 后正文逐字节相同）`,
    );
  }
  reports.push(report);
}

// ── 7. GetNav（形状级：9991 是测试库，分类数不同） ────────────────────────
{
  const report = makeReport("GetNav");
  const golden = readGolden("nc_GetNav.json");
  const ours = await getAppNav(d1, "public");
  const ourBooks = new Map(ours.flatMap((c) => c.navList.map((b) => [b.bookName, {...b, group: c.name}])));
  const goldenNames = new Set(golden.map((c) => c.name));
  const ourNames = new Set(ours.map((c) => c.name));
  const chengShuDrift = {count: 0};
  for (const name of goldenNames) {
    if (ourNames.has(name)) {
      report.same += 1;
    } else {
      pushDiff(report, "分类缺失", `netcore 有「${name}」`, `本项目分类: ${[...ourNames].join("/")}`);
    }
  }
  for (const category of golden) {
    for (const book of category.navList) {
      const mine = ourBooks.get(book.bookName);
      const at = `${category.name}/${book.bookName}`;
      if (!mine) {
        pushDiff(report, `${at} 缺失`, book.bookName, "(本项目无)");
        continue;
      }
      // chengShu：9991 是测试库，10 本书该列几乎全空；本项目取 go-live 数据（与切换前
      // 旧端 wire 逐字相同），差异记数不判失败。
      if (book.chengShu === mine.chengShu) {
        report.same += 1;
      } else {
        chengShuDrift.count += 1;
      }
      expectText(report, `${at}.imageUrl`, book.imageUrl, mine.imageUrl);
      expectText(report, `${at}.author`, book.author, mine.author);
      expectNumber(report, `${at}.caseTag`, book.caseTag, mine.caseTag);
      expectText(report, `${at}.desc`, book.desc, mine.desc);
      expectNumber(report, `${at}.chapterCount`, book.chapterCount, mine.chapterCount);
      expectExempt(report, 2); // caseId / bookNo（新 id）
    }
  }
  if (chengShuDrift.count > 0) {
    report.notes.push(`chengShu 漂移 ${chengShuDrift.count} 本（9991 测试库该列空，本项目有值）`);
  }
  reports.push(report);
}

for (const report of reports) printReport(report);

const failed = reports.filter((r) => r.diffs.length > 0);
console.log("");
console.log(`库：${dbPath}`);
console.log(`golden：${goldenDir}`);
console.log(
  failed.length === 0
    ? `全部 ${reports.length} 个接口 0 差异。`
    : `${failed.length}/${reports.length} 个接口有差异：${failed.map((r) => r.endpoint).join(", ")}`,
);
d1.close();
process.exit(failed.length === 0 ? 0 : 1);
