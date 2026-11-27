# 项目技术细节分册（docs/agents/project-notes.md）

> 2026-11-13 从 `.workbuddy/memory/MEMORY.md` 迁出，**49 条逐字保留**。`MEMORY.md` 是每轮自动注入的浓缩红线，每节回指唯一的根 `AGENTS.md` §X 与本册。项目骨架已并入 `AGENTS.md`（§0~§8），本册按需 `Read`，不占常驻。

> 只留跨会话仍成立的规则与陷阱；过程与数字底稿在 `.workbuddy/memory/2026-*.md`、`.scratch/`、`.tasks/`。写新条目先并入既有节。

## 硬约束
- 普通任务不跑 `yarn test/typecheck/check`、`scripts/check-*`、构建、dev server；**测试只写不跑**，门禁只在用户手动触发 `.microfeed-gate-subset` 时按其范围执行。自验用只读探针（sqlite `mode=ro`）。
- 提交前 `git diff --check` 无输出；不提交 `main`、不自动建分支/提交/push；分支 `<type>/<short-kebab-case>`；中文单行 `type(scope): 描述`；改 i18n 须 `yarn i18n:check`。
- 注释禁「要…而不是…」「不是…而是…」与黑话「落地/钉死/对齐」；中文注释、术语保留英文。fast-fail：不捕获错误、不做 fallback；禁 mock/伪造/workaround；禁程序化改代码（heredoc/python/sed 改源码）；临时文件放 `.agent-tmp/` 用完删。
- 不写断言 `docs/`/README 散文的单测，文档走 `yarn docs:check`。OpenAPI 真源 `OpenApiDocument.ts`；后台分页 `normalizeAdminItemListLimit(webSettings.itemsPerPage)`。
- 上游 origin=andylxy/microfeed 活跃：新逻辑放 `ext_*`/新文件，上游文件只插行级改动（方案授权的前台页面改写例外）。
- 参考页面/链接必须读全（含子组件、样式、数据来源）；不绕行既有依赖、禁造轮子；禁 ASCII Art（用 mermaid）。新增功能先查重→扩展→新建；**加页面 ≠ 加权限码**。
- 架构决策先落 ADR 文件再引用（`check-adr.ts` 扫 `migrations/*.sql` 注释里的 `ADR-NNNN`）。ADR 状态只有 `Accepted`(+括注) / `Proposed`。

## 本机环境
- `yarn` = `./node_modules/.bin/yarn`，前置 `export PATH="/c/Users/zhs/.workbuddy/binaries/PortableGit/versions/1.2.0/usr/bin:$PATH"`；`CODEBUDDY_SAFE_DELETE_ENABLED=0`，否则 >50 文件批量删闸会杀 typecheck/dev。
- node 走 `C:/Users/zhs/.workbuddy/binaries/node/versions/22.22.2-6/node.exe`；`node:sqlite`（`DatabaseSync`）可直接开 D1 sqlite，`--import tsx` 能 import `src/**/*.ts` 并解析 `@/` 别名。`dev-local.bat` 的 `NODE_DIRS` 必须写 `22.22.2-6`（曾写 `-3`，目录不存在会静默回落到系统 node 24）；该文件是 GBK，改它只能用编码感知的字节替换，Edit 工具会写坏中文。
- vitest 须 `cd /D/git/AiCode/microfeed`（大写盘符）+ `unset NODE_OPTIONS *_PROXY`；unit 默认 config、worker 用 `--config vitest.worker.config.ts`。单元环境建不了 better-auth，这类断言放 `tests/worker/`。
- `yarn typecheck`（astro check）与 dev 并发会让 Vite 重新预构建依赖，浏览器缓存的旧哈希 chunk（`useButton-*.js?v=…`、`DialogHandle-*.js`、`CompositeItem-*.js`）404，astro-island hydration 连带失败。处置：停 dev → `rm -rf node_modules/.vite/deps node_modules/.vite/deps_astro node_modules/.vite/deps_ssr`（带 `CODEBUDDY_SAFE_DELETE_ENABLED=0`）→ 重启 dev。缓存文件名哈希变了就是明证。
- dev server 启动报 `Another astro dev server is already running` 但 4321 无监听 = **陈旧锁**：`.astro/dev.json` 记着上一次 dev 的 pid，该 pid 被 OS 回收给无关进程（实测回收给 `wps.exe`），astro 误判「已在跑」拒启。处置：`rm -f .astro/dev.json`（可再生产物）后重启。`dev-local.bat` 的 `:clean_stale` 已加此清理（`:do_start`/`:do_startbg` 启动前都会跑）。
- agent 沙箱里直接 `yarn manage dev` 会在依赖重优化时崩（`SAFE_DELETE_BULK_CONFIRM_REQUIRED`，Vite 把 `.vite/deps_ssr_temp_*` 1839 个文件轮转删除被 safe-delete 闸拦下）。这是沙箱闸误伤 Vite 自身缓存轮转，非项目 bug（用户自己终端跑 `dev-local.bat` 无此问题，该 bat 已 `set CODEBUDDY_SAFE_DELETE_ENABLED=0`）。agent 侧临时起 dev 验证须 `CODEBUDDY_SAFE_DELETE_ENABLED=0 yarn manage dev`；但 agent 后台任务的服务会被任务生命周期回收，长时 UI 调试仍按 `local-env.md` 由用户终端跑。
- 断言 AppError 用 `rejects.toMatchObject({status, i18nKey})`；`toSatisfy` 非内置。**TS 6.0 跨文件 `in` 收窄**：跨 import 的 union 上收窄成 `{x: unknown}`，须写类型谓词。

## RBAC 与权限快照
- 登录=邮箱或用户名（3–32 位 `[a-zA-Z0-9_.]` 存小写），多角色并集；401→428→`*`→code∈perms→403；`CODE_LOCKED_ROLES={super_admin, readonly}`。
- **权限码三镜像** = `Constants.ts` + `rbac/seed.ts` + migration，并在 `ext_permission_nodes` 加 `kind='code'` 叶子挂 page 下（ADR-0038）；`ext_permissions.id` = `p_`+code（冒号换下划线）；侧栏码 `page_<x>` 去前缀即 `ADMIN_MENU_CODES.<X>`，`audience` 是 PC/App 分区唯一依据，层级列是 **`parent_code`**。
- **板子租约必须放行 `*`**：`LEFT JOIN … WHERE p.code='*' OR n.audience=?`；写死 `JOIN kind='code'` 会裁掉 `*`（防线：`rbac.test.ts` 的 `superAdmin.permissions === ['*']`）。角色 CRUD 只在 `RoleManagerDialog`；super_admin/readonly 前后端都禁改码与删。
- 快照 `ext_user_permissions` 唯一入口 `rbac/snapshot.ts`；**改真源的 9 个写入点须同批 `db.batch` 重算**，漏一处权限永久陈旧（`permission-snapshot.test.ts` 扫语法树）。
- **`banned` 不可物化**（点查 `auth_user LEFT JOIN ext_user_security`）；三处登录闸门同判据；零角色账号无快照行 → 拒进后台。`is_member` 是产品策略不是权限码；`SNAPSHOT_TABLES.durable/ephemeral` 必须登记新表。
- `requireAudienceGuard`：desktop→`system:role:manage`、app→`system:app-capability:manage`，端缺席 400。

## 架构门禁
- 四脚本 check-adr / check-migrations / check-server-layout / check-endpoint-registration（公共层 `gate-utils.ts`）；**新增 `src/server/<feature>/` 必须加 `WHITELIST`**。`scripts/` 不在 tsconfig include，靠 tsx 实跑。
- `check-front-site-decoupling.ts`（ADR-0066，`DECOUPLE-001`～`006`）**手动触发**；判定先剔 `front-decoupling:ignore-*` 区段再剥注释；`FROM ${` 动态表名拒收。
- 端点 56 handler = 25 OpenAPI + 17 exempt + 14 AppBookRequest；匿名名单 SSOT = `access.ts` 的 `APP_BOOK_REQUEST_ANONYMOUS_ROUTES`；ajax 后台端点走 `requireRbac`。
- 迁移命名 `NNNN_<type>_<desc>.sql`；**`<type>` 词表只有 `schema/index/data/seed/cleanup`**（`check-migrations.ts` 的 `ALLOWED_TYPES`，`add`/`fix` 之类会直接 MIG-003 红），加列与灌数拆两个文件；MIG-004 只 `data`/`cleanup` 要 `-- rollback:`；冻结名单到 0107。D1 扫描顾问模式；SQL 抽取四坑 = 行注释先剥、转义引号还原、`${...}`→`?`、计时占位符绑整数 1；库里无 `sqlite_stat1`。
- `yarn rbac:gen` 一码一份迁移，缺中文短名首遍**不产迁移且退出码 0**；两码占 2 号，手写迁移须顺延否则撞号。`ext_permission_nodes.sort` 分口径：`group_content` 组内 page max=117（追加用 118）、desktop page 610、app 804。

## 独立模块与前台（ADR-0058/0061/0062/0065/0066）
- 六个模块（book_info / book_chapter(+body) / fang_yao(+body) / ming_ci / zhong_yao / yao_alia）都不碰 items/channels。层：`shared/<X>.ts`（Zod 真源）→ `server/<mod>/{types,store,handlers}` → `pages/[adminPath]/ajax/<mod>/`（requireRbac）→ `<mod>/index.astro` + `components/admin/<mod>/*App.tsx`。
- 横切必补：`Constants.ts`、`rbac/seed.ts`、`AdminPageGuards.ts`、`StringUtils.ts`、`i18n/{zh-CN,en}.ts`（**双语键数相等**）、layout 白名单、`SNAPSHOT_TABLES`；`menu.item.*` 与 `ADMIN_MENU_CODES` 一一对应。
- 两步删除：软删 → 物删只对已软删（409 `purgeNeedsDelete`）；排序 `MAX+1`+UNIQUE。单条 SQL 约 100KB 上限，种子拆批 `INSERT OR IGNORE`（只播不覆盖）。
- **前台零耦合**：前台 SQL 不得出现 `items`/`channels`/`ext_category`/`ext_book_stats`/`ext_book_status`；可见性只看 `deleted_at`，书级加 `book_info.hot_book = 0`（0 公开/1 隐藏/2 会员）。旧地址一律 404，不补 `legacy_item_id`、不建重定向。分类地址段是 `book_groups.key`。
- 前台正文：`bencao_yao_name` 非空才拼 `section_note`；`book_chapter_body` 全序键只有 `receipt_no`；`ext_annotation_markers.link_type` 是唯一允许读的 `ext_*`。已知例外：`middleware.ts` 每非 App 请求仍 `loadFeed`；`robots.txt` 经 `loadPublishedFeed`。
- `FeedDb.getContent()` 的「出厂初始化」判据是 **`settings.webGlobalSettings` 是否存在**，不能写成「settings 表非空」——0172/0174/0178 会往 settings 播 `book_groups`/`book_info_statuses`/`ming_ci_groups`，旧判据会让全新实例永不跑 `initDb()`（`publicBucketUrl`/`favicon`/`itemsPerPage`/主频道全缺）。initDb 只返回出厂默认值，调用方要把它与库里已有分类、真实主频道合并。
- `book_chapter.chapter_no` 是**全局 UNIQUE**（0181），`chapter_section` 才是书内序号；造测试数据时两本书同 section 必须另给 chapter_no。同理 `fang_yao` 书号走 `source_book_legacy_id`（JOIN `book_info.book_no`），不是 `book_info.id`。

## App 端点数据源（ADR-0074，2026-11-10 切换完成）
- `src/server/tcm/reads.ts` 8 函数只读新表；`GetTipsStyleConfig` 不切（读 `ext_annotation_markers`）。wire 形状照 netcore，**逐字节对齐**用 `yarn verify:app-wire`（`scripts/verify-app-wire-golden.mjs`，只读真库 + `.scratch/app-wire-diff/nc_*.json`）自验；现状 7/7 接口 0 差异。
- JOIN 键是 `book_no` 不是 `book_info.id`：`book_chapter/fang_yao.source_book_legacy_id` 存 netcore 数值书号（`1001000`）。会员门判 `hot_book`（0/1/2）+ `deleted_at IS NULL`，公开档读会员书返回空。
- `GetAllZhongYao` = 172 味基线 + 经疏 body 按 `JINGSHU_BODY_ORDER`（源 MySQL 主键序，已排除丹砂/石钟乳/空青 3 行漂移）遍历，首建 `"  $u{名}"+NL+"$q{《神农本草经疏》}    "+title+NL+note`、同名合并 `prev+NL+NL+"$q{《神农本草经疏》}"+title+NL+NL+note`（NL=`\r\n`）→ 601 味逐字节一致。429 锚点 `zhongyao-anchor.ts`、`tcm/ordering.ts`、`rawParagraphText` 均已删除。
- varchar 数值列（`chapter_section`/`section`）必须 `Number()` 后再进 wire；`fang_yao_body.amount`/`extra_process` 的 NULL 要透传 null（压成 `""` 会与 netcore 差 29 处）。`ming_ci.imageUrl` 取 `show_image`（17 条里 2 条有图）。
- 两处字段靠数据迁移补齐：`fang_yao.yao_count`（0195 建列 / 0196 回填，源 `YaoCount`，与组成行数无函数关系）、`book_info.case_tag`（0197，源 `WorkInfo.Case`，App 靠它决定方药页/单位页显隐；0175 播种写空串 → caseTag 全 0）。
- **GetAllZhongYao 行源 = 源书号 `book_no='400100'`**（《神农本草经疏》）：`case_division='bencao'` 有 4 本，其中「神农本草经・(人纪)」另有 385 行有名 body，用它定位会多并药味；`receipt_no` 区间是历史巧合。顺序由 `jingshu-body-order.ts` 的 1037 项清单承载（netcore body 查询无 ORDER BY → 源主键序，既不等于 `receipt_no` 也不等于 `chapter_section` 序）；3 行漂移（丹砂/石钟乳/空青）走 `JINGSHU_DRIFT_RECEIPTS` 显式排除，**清单外出现有名行直接抛错**（后台新增本草药条后须重生成清单，否则端点 500）。
- 已知偏差：`fang_text` 11 方为花括号配平修复（去 `{}` 后逐字节相同，0187 记录）；`source_fang_legacy_id` 与 9991 抓包整体漂移（只校验整数形态）。
- **写路径清桶已落地（t9）**：编排在 `src/server/cache/app-write-purge.ts`（`collect*` + `flushAppCacheKeys`），键拼法在 `src/server/cache/app-cache-keys.ts`——**keys 层必须无 `cloudflare:workers` 依赖**，否则 book-info / book-chapter / fang-yao / zhong-yao 的 unit 测试在 import 阶段就崩。删除类 handler 必须「先收集键、后写库、再删键」（行删了反查不到外键）。旧 `FeedCrudManager.purgeAppContentCaches` 与 `extCategory` 的 nav 清桶已删。

## 本地 D1 与同步
- 真库 `.microfeed/instances/<name>/local-state/v3/d1/miniflare-D1DatabaseObject/*.sqlite`；裸 `wrangler d1 --local` 走 `.wrangler/state/`。操作实例库**必须同时带 `--persist-to` 与 instance 的 `--config`**。多 sqlite 并存按 `d1_migrations` 记录数取最大者；WAL 未 checkpoint 他连接看不到。
- `yarn manage <cmd>` 默认走**远程生产库**，本地须 `--local`；`snapshotSql` 跳过生成列；`d1_migrations.name` UNIQUE → 重放 0 行，台账可能有孤儿。
- 远程同步（`docs/agents/d1-sync.md`）：counts 查不出「行数相同内容不同」；`sync-tables.mjs` 对远程独有主键生成 DELETE，只支持单表；`ENV_BOUND` 5 张覆盖即毁生产密钥；`items` 整表重推 ≈ 3 个日写额度。永久例外 = 远程主频道 `_WgpmyEc5Ze` 的 `data.link` 与 `auth_account` 口令。
- 只改根 `wrangler.jsonc` 不够：`dist/server/wrangler.json` 是 dry-run 实际读取的产物，须重生成 instance 配置并 build。它是 `no_bundle:true`+`bindings=[]` → dry-run 验不出 DO 类，改查 `dist/server/entry.mjs` 命名 export。

## 后台 UI 范式
- 双栏列表页：`AdminTreeNavLayout`（零业务）+ `AdminGroupTree`（受控，分组与计数由调用方算）。`subgroups?` 递归；多层键加前缀；`emptyTreeText` 走递归 `hasVisibleLeaves`。卷章页三层树（ADR-0063）：`source_book_id → book_info.id → case_division`。
- 间距：卡片 `rounded-[14px] border bg-card p-5 text-card-foreground shadow-xs`；标题 `<h2 class="text-lg font-semibold">`；字段网格 `grid grid-cols-1 gap-4 md:grid-cols-2`；分组间 `mt-5`。5 个后台 App 的 `formToPayload()` 统一 `Record<string, unknown>`。
- `menu-open-state.ts` 是展开态唯一 store；`transition:persist` 岛屿不更新 props；设置页 replaceState 不触发 hashchange。单测 D1 假实现「每文件自带一份」是全仓约定。
- 写操作收尾：404 / 409 = 目标被别处删改，两个 Pi 列表页统一走 `piStaleWrite.ts` 的 `useStaleWriteSettler(load, exitSearch)`（弹文案 → 收面板 → 退搜索 → 重拉，返回 true 则由调用方 return；记忆页 5 处 + 笔记页 2 处）。`message` 传 `t()` 结果而非键名，`check-i18n.ts` 只按 `t("字面量")` 扫引用。`DELETE` 的 404 例外（幂等收尾不弹错）。写成功后也要 `exitSearch()`：列表与详情取 `hits ?? notes`，只 `load()` 会让界面停在写前快照（笔记页 3 个写操作已补）。

## 测试坑
- **worker 测试库会应用全部 migrations 种子**（10 书 / 445 章 / 8,066 正文 / 172 味药 / 17 名词 / 804 方），断言必须分两套：真实种子口径（锁 golden 数字）+ 自造数据（书号用 9900001 段、名称带「测」，只断言自己那几行）。用 `INSERT`（非 `OR REPLACE`）暴露撞号。
- `serviceError()` 不传 request → `AppError` 也不本地化（回默认英文）；普通 Error → 500。`check-i18n.ts` 只收 `new AppError(<字面量>)`，用错误常量表时 `errors.*` 键 0 处被收集。
- 新增按 `owner_user_id` 引用的表必须同步 `USER_OWNED_TABLES`、`USER_COLUMNS`、`user-delete-coverage.test.ts:163` 的数字。

## 在途方案（Proposed，未执行）
- 助手模块 `.tasks/2026-11-10-assistant-module-spec.md`（v3，665 行 / 55 步）：纯 D1 + 现有 1 条每小时 cron、AI 提议 + 人工确认、0 个直接写库工具。**cron 硬依赖**：实例与 `dist/server/wrangler.json` 的 `crons` 当前 0 条（`manage-cli/lib/config.ts:781-782` 仅 `webhookEnabled` 时注入）。基线：`ADMIN_PAGE_GUARDS`=44、`ADMIN_MENU_CODES`=28、`PERMISSION_CODES`=61、`ext_permission_nodes`=101。
- Pi 方案 `.tasks/2026-11-09-pi-ai-module-spec.md`（v3）：与助手模块共用编号空间（ADR / 迁移 / WHITELIST / durable 表），**不得同时执行**，落盘前重取数。
