# 修复：App 目录（GetBookChapter）卷序错乱 / 卷缺失 / 空目录

- **关联 bugsList 行**：2026-11-14 App GetBookChapter 卷序错乱、部分卷不返回、个别书整本空目录
- **严重度**：阻塞（会员书整本打不开、正常书目录错位）
- **状态**：🔧 修复中

### 现象

移动端（Android `AndroidProject-old`）打开书后目录三处与 web 前台不一致（web 正常）：

1. 卷序错乱：以《伤寒金匮・(宋版)》（`book_info.id = q6u5siNb2hT`，27 卷）为例，App 目录顺序是 0,1,10,11,…,19,2,20,…，不是 0,1,2,3…
2. 部分书整本目录为空：《金匮要略・(人纪)》（`Kcb7X2K5LTh`）25 卷一条不返回。
3. 有的书只返回两卷：《神农本草经疏》（`OsOP62cyp3j`）79 卷只返回 2 卷（`4001045` / `4001061`）。

### 复现步骤

1. 本地实例 `ctwh-881019-xyz` 起 dev server（`yarn manage dev --local --instance ctwh-881019-xyz`）。
2. `GET /api/AppBookRequest/GetBookChapter/?bookId=<bookId>`（需 `app:chapter:read`，App 已登录 `test@qq.com`）。
3. 对比 `GET /book/<bookId>/`（web 前台卷列表）。

### 根因

`src/server/tcm/reads.ts` 的 `getAppBookChapters` 两处口径与 web 前台不同：

1. **排序键错**：`ORDER BY bc.chapter_section`。`chapter_section` 是 `VARCHAR`（保真源 `ChapterSection`，跨书异构），文本序把 `10` 排在 `2` 前面；源 .NET 与 web 前台 `listVolumesByBook` 都按 `chapter_no`（INTEGER）排。
2. **多筛了 `is_enable = 1`**：源数据 445 行里 102 行 `is_enable = 0`，其中 `400100` 79 卷只剩 2 行启用、`9050000` 25 卷全为 0。web 前台 `listVolumesByBook` / `getVolumeWithSections` 只挡软删、不挡 `is_enable`，于是 App 比 web 少 102 卷。该过滤是切源时照抄源 .NET `Status.ENABLE` 的产物（见 `.scratch/app-datasource-switch/issues/05-t4-chapters.md`），与 web 口径冲突。

### 修复方案

- 落点层级：`src/server`（读函数），不改 `src/shared` 与生成产物。
- 分层约束：server 只依赖绑定/D1，未引入 client 依赖，符合 §3 三条铁律。
- 改动文件：
  - `src/server/tcm/reads.ts` — `getAppBookChapters`
  - `src/server/cache/app-cache-keys.ts` — `APP_BOOK_CHAPTERS_CACHE` 改 `book-chapters-v2`
  - `src/server/cache/cache-control.ts` — `BUCKET_OF_CACHE` 同步新缓存名
  - `tests/worker/app-cache-control.test.ts`、`tests/worker/app-public-cache.test.ts` — 跟随缓存名（后者改用常量拼键，下次改名不再漏）
- 改法：
  - `ORDER BY bc.chapter_section, bc.id` → `ORDER BY bc.chapter_no, bc.id`（与 web `listVolumesByBook` 同键；`9040000` 的「前言」源 `chapter_section = 904000203` 是源数据笔误，按 `chapter_no` 仍排第 3 位，按数值排会被甩到末尾）。
  - 删除 `AND bc.is_enable = 1`，改为与 web 一致只挡 `deleted_at`；会员门（`hot_book = 2`）保持不变。
  - 章节桶改名 `book-chapters` → `book-chapters-v2`：旧桶里存的是错响应且 TTL 24h、部署不失效，换名字让新响应落新键（与 `nav-v3` 同一套做法），旧条目自然过期，**上线不需要手动清桶**。
  - 函数头注释写清两条口径的来源与理由。
- 上游隔离：`src/server/tcm/reads.ts` 是本项目新增文件（非上游 microfeed 文件），直接改不需 `ext_*` 隔离。
- D1 查询：过滤条件不变（`bi.id = ?`），排序由文本列换整数列；`book_chapter` 仅 445 行、单书上界 81 行，排序仍是 TEMP B-TREE，`d1scan:ignore` 注释同步改为 `ORDER BY chapter_no`。
- 缓存：结果进 `APP_BOOK_CHAPTERS` 共享桶（键 `<bookId>:<tier>`），上线后需清桶才能让 App 立刻拿到新目录；本地验证前先跑 `CODEBUDDY_SAFE_DELETE_ENABLED=0 node scripts/clear-local-cache.mjs <实例>`。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`。
- 自验用只读探针（`mode=ro` 的 sqlite + 接口 curl）与设备实测（adb）：
  - 只读探针：`book_chapter` 按 `chapter_no` 与按 `chapter_section` 排序对 7 本书逐本比对，仅 `9040000` 不同（源笔误行），其余全等；`is_enable = 0` 共 102 行分布在 `400100`(77)、`9050000`(25)。
  - 设备实测：模拟器 `emulator-5554` 装 debug APK，逐本打开目录核对卷数与顺序。
- [ ] 写出回归测试（不运行）
- 回归影响：App 目录卷数会变多（`400100` 2 → 79、`9050000` 0 → 25），文档/统计类若按「启用卷」计数需同步认知。

### 完成记录（修完补，必须绑真实证据）

- 实际改动文件：`src/server/tcm/reads.ts`（`getAppBookChapters`：删 `AND bc.is_enable = 1`、`ORDER BY bc.chapter_section, bc.id` → `ORDER BY bc.chapter_no, bc.id`，函数头补两条口径说明；同文件另有早前会话遗留的缓存 TTL 注释修订，与本修复无关）。
- 证据：
  - 只读探针（`mode=ro` 打开本地实例库，2026-11-14）：
    - `book_chapter` 445 行，`is_enable = 0` 共 **102** 行，分布 `400100`=77 / `9050000`=25（其余书全 1）。
    - 按 `chapter_no` 与按 `chapter_section` 逐本比对 7 本书：仅 `9040000` 不同（源笔误行 `904000203`「前言」），其余 6 本顺序全等。
    - 无 `NULL`/非数字 `chapter_section`、无同书重复 section、`chapter_no` 无重复。
  - 设备实测（`emulator-5554`，debug APK 连 `10.0.2.2:4321`，会员账号）——首页刷新后 logcat `DataRepository`：
    `保存书籍 OsOP62cyp3j 共 79/79 章`、`Kcb7X2K5LTh 共 25/25 章`、`q6u5siNb2hT 共 27/27 章`、`5IGM9t76quT 共 31/31 章`、`ydyQltIuQv6 共 22/22 章`、`tZYk25WiJ0R 共 81/81 章`、`drsRImTi5tv 共 81/81 章`、`ghBqURJwurj 共 81/81 章`、`XNK0VFX39Xv 共 11/11 章`、`ZhuBd0Vj7kl 共 7/7 章`（修复前：`OsOP62cyp3j` 2 章、`Kcb7X2K5LTh` 0 章、`5IGM9t76quT` 1 章）。
  - App 本地库逐本比对：导出 `databases/myzhongyi.db`，10 本书 `CHAPTER` 行数与 `book_chapter` 一致、`ORDER BY _id` 的 `CHAPTER_SECTION` 序列与 `ORDER BY chapter_no` 完全相同 → `ALL_MATCH: True`。
  - web 前台对照（同实例）：`/book/OsOP62cyp3j/` 卷链接 **79**、`/book/q6u5siNb2hT/` **27**，与 App 一致；会员书 `Kcb7X2K5LTh` 未登录访问 web 为 404（前台隐藏会员书），App 会员档 25 卷。
  - 界面核对：神农本草经疏目录 79 条且顺序同源文；伤寒金匮・(宋版) 目录 `刻仲景全书序 / 伤寒论序 / 伤寒卒病论集 / 辨脉法第一 / 平脉法第二 …`（不再是 0,1,10,11… 的文本序）；金匮要略・(人纪) 25 条；新可见卷 `4001005` 正文可加载（`GetChapterContent?contentId=4001005` 成功，落库 1 条内容）。
- 结果：App 目录卷数/顺序与 web 前台完全一致，三处现象全部消失。
- 缓存验证：刷新后本地缓存里出现 10 条 `…/app/book-chapters-v2/<bookId>:member`（旧 `book-chapters/*` 10 条仍在，24h 自然过期）；全程无 `app-cache: 缓存名未登记到控制项` 报错，说明 `BUCKET_OF_CACHE` 同步到位。
- 上线注意：换键已让旧错响应失效，无需手动清桶；若仍想立刻回收旧桶，可 `POST /admin/ajax/cache/purge {"scope":"chapters"}`。
