## 功能：Pi 笔记/记忆页 UI 交互结构重做（参照 talorys）

- **状态**：已完成（2026-11-20 工单链执行 + code-review + CDP 真机验证全绿）
- **日期**：2026-11-20

### 背景与目标

`/admin/pi/notes/`（`PiNotesTab.tsx`）与 `/admin/pi/memory/`（`PiMemoryTab.tsx`）在 11-17~11-18 三期改造中已按 talorys 复刻过一轮（见 `2026-11-17-pi-ui-redesign.md` §落点表、`2026-11-18-pi-layout-talorys-phase2.md`、`2026-11-18-pi-interaction-talorys-phase3.md`），但对照刚完成的 **PiTaskTab（talorys Tasks 权威范式，ADR-0084）** 仍存在交互完整性与一致性的明确差距。本次做**结构重做级别**的补齐：保留两页既有布局骨架（Notes 局部两栏 / Memory 居中单列，符合 redesign §落点表定义），把缺失的交互标配补到与 PiTaskTab 同级，并消除原生元素。

**用户拍板（AskUserQuestion 两项）**：
- 范围 = **结构重做**（非轻量补齐）。
- 笔记右栏 = **只读预览 + 追加**（不换 AdminMarkdownEditor 内联编辑器；受后端 `content` 追加语义限制）。

**权威参照**：`PiTaskTab.tsx` 三标配 = Skeleton 加载态 + 删除走 AlertDialog 确认 + PageHeader/EmptyState。

### 落点

- 层级：`src/components/admin/pi/`（`PiNotesTab.tsx`、`PiMemoryTab.tsx`）+ `src/shared/i18n/{zh-CN,en}.ts`（各 +2 键）。
- 分层约束：纯前端展示层，不碰 server / pages / API / D1 / 权限码 / 迁移，符合 AGENTS.md §3 三条铁律（React 组件只落 client 侧展示，不 import server）。
- 是否新增模块：否。

### 查重与扩展点

- 既有实现：
  - `PiNotesTab.tsx`（309 行）：局部两栏已有，缺 PageHeader / Skeleton / 删除确认。
  - `PiMemoryTab.tsx`（425 行）：PageHeader + StatusTabs + 分组已有，缺 Skeleton / 删除确认。
  - 参照范式 `PiTaskTab.tsx`：Skeleton §402-407、删除 AlertDialog §457-481、PageHeader §364、EmptyState §409-423。
- 对应扩展点：无新增页面/权限码/端点/迁移/主题/CLI —— 纯既有页交互增强。
- 复用组件（全部已存在，禁造轮子）：`PageHeader`（`ui/page-header.tsx:11-31`，支持 `action` slot）、`Skeleton`、`AlertDialog`、`EmptyState`、`Badge`、`AdminDialog`、`AdminMarkdownPreview`。

### 改动规格（逐文件、函数级）

#### `PiNotesTab.tsx`

| # | 改动点 | 现状行号 | 目标（对照 PiTaskTab） |
|---|---|---|---|
| N1 | 页头 | §161-167 裸 `<h2 text-lg>` + icon-sm Plus | 换 `PageHeader`：`title=t("pi.notes.title")`、`description`、`action=<Button size="sm"><Plus/>{t("pi.notes.newNote")}</Button>` |
| N2 | 加载态 | 无，首帧闪空态 §182 | 加 `loading` state；`load()` 起 `setLoading(true)`、finally `setLoading(false)`；渲染 `loading ? <Skeleton className="h-14 w-full rounded-xl"/>×N : ...`（照搬 §402-407） |
| N3 | 删除确认 | `removeNote` 点 Trash2 直接 DELETE §228-230 | 包 `AlertDialog`：Trash2 改 `onClick={()=>setRowDeleteNote(note)}`；确认框 title/description 用新 i18n 键；`AlertDialogAction variant="destructive"` 调 `removeNote`。照搬 `rowDeleteTask` 模式 §457-481 |
| N4 | 右栏形态 | 只读预览 + 追加/改名 AdminDialog | **保持不变**（用户拍板只读预览+追加），仅随 N1-N3 联动微调 |
| N5 | 原生元素清扫 | 详情 projectKey 裸 span §233 | 改 `Badge tone="neutral"`，与 Memory category Badge 一致。左列表分组头 `<h3>` 为语义标题非控件，保留 |
| N6 | 数据完整·截断（R1） | `load()` §43 未传 limit | fetch 显式拼 `?limit=200`——后端 `clampLimit(query.limit, 50)`（handlers.ts:371）默认 50，第 51 条起的笔记被静默截断；PiTaskTab §162-163 已传 200，照抄同参数 |
| N7 | 数据异常·stale（R4） | `removeNote` §116-124 成功后只 `void load()` | 删除成功后若 `hits !== null` 同步 `setHits` 过滤掉被删 id 并清 `selectedId`——否则被删行滞留搜索结果与右栏预览，后续 PUT/DELETE 打到幽灵 id |
| N8 | 数据异常·并发（R5/R9） | `removeNote` 无 pending 守卫；`appendToNote`/`renameNote` §84 只特判 400 | ①删/追加/改名加 pending 守卫（照抄 PiTaskTab `togglingId` §143,210）；②DELETE 404（handlers.ts:423 0 行→notFound）视为「已删除」静默处理，不再弹 networkError；③PUT 404 特判提示「已不存在」 |
| N9 | 数据异常·FTS（R7） | `search()` §126-139 原样提交 | 提交前 `query.replaceAll('"', "")`——`toFtsPhrase`（ItemSearchSql.ts:228-232）产出 `"…"` 短语，输入含 U+0022 打破引号 → FTS5 syntax error → HTTP 500 |
| N10 | 数据异常·key 碰撞（R8） | 分组 key §146 `key \|\| "__ungrouped"` | 哨兵换不可碰撞值（如 `"\u0000grouped"`），消解用户 projectKey 恰为 `__ungrouped` 时两 section React key 重复 |
| N11 | 数据异常·追加上限（R10） | `appendToNote` 无预检 | 追加框加字符计数提示：`现长 + 输入 ≤ 100_000`（`PI_NOTE_CONTENT_MAX`，Pi.ts:223；JS `.length` UTF-16 ≥ SQLite 码点 length，预检偏保守安全） |
| N12 | 加载失败态 | `load()` catch 只 toast | 加 `loadFailed` 三态：catch 内 `setLoading(false)+setLoadFailed(true)`，渲染 `EmptyState`+重试按钮（照抄 PiTaskTab §408-417）；toast 是瞬态反馈，界面需停在明确失败态 |

#### `PiMemoryTab.tsx`

| # | 改动点 | 现状行号 | 目标 |
|---|---|---|---|
| M1 | 加载态 | 无 §289/319 直接判空 | 加 `loading` state + Skeleton **h-16×3**（memory 行 ≈68px=py-3+24+20，notes 行 ≈52px 用 h-14 匹配；PiTaskTab §402-407 为 h-14×3）；fetch 结构随 M6 改三路后包 setLoading |
| M2 | 删除确认 | `removeFact` 点 Trash2 直接 DELETE §207-215 | 包 `AlertDialog`，模式同 N3 |
| M3 | 评审区 | 冲突卡 §293-317 | 保持；仅随 M1 加 Skeleton 分支。评审 4 动作按钮已用项目 Button，合规 |
| M4 | 原生元素清扫 | 事实行 source 裸 span §185 | 改 `Badge tone="neutral"`，与 category/status Badge 同行一致 |
| M5 | 行交互 | hover 显隐按钮 `opacity-0 group-hover` §188 | **保留**（符合 talorys 行 hover 交互）；行尾按钮统一照抄 PiTaskTab §286 形制：`size="icon-sm"` + `className="mt-0.5 shrink-0"` |
| M6 | 数据完整·截断+状态段（R1/R2/R12） | `load()` §56-58 拉 facts 不带 status/limit | facts 改三路并发 fetch：`?status=active&limit=200` / `?status=uncertain&limit=200` / `?status=historical&limit=200`——后端默认 limit=50 且**不带 status 时强制回落 `active`**（handlers.ts:220-222），现状 uncertain/historical tab 恒 0 行、全部 count=active 数 ≤50；三路后 allFacts 合并三段，StatusTabs count 语义统一为全量。handlers 接受合法枚举 status（非枚举值才回落），前端可做，不碰 server |
| M7 | 数据异常·静默失败（R6） | §60-61 `if (factsRes.ok)` 不成立即跳过 | facts/reviews 任一 `!ok` 一律 `throw` 进统一 catch——现状端点非 2xx 时界面恒空态 0 反馈 |
| M8 | 数据异常·stale+并发（R4/R5/R9） | 同 N7/N8 | 同 N7/N8：删除后刷 hits、pending 守卫、DELETE 404 静默、PUT 404 特判 |
| M9 | 数据异常·FTS（R7） | 同 N9 | 同 N9：搜索提交前 strip `"` |
| M10 | 数据异常·key 碰撞（R8） | 分组 key §224 `fact.category \|\| "—"` | 哨兵换不可碰撞值，消解 category 恰为 `—` 时与未分组并入同组、count 虚并 |
| M11 | 加载失败态 | 同 N12 | 同 N12：`loadFailed` 三态 + EmptyState 重试 |

### 数据完整性/异常风险核准（双轴审计 2026-11-20）

> 审计方法：code-review 双轴并行子代理，全链路核准 组件↔ADMIN_URLS↔路由↔handler↔store↔schema。14 项风险逐项定量；处置 = 采纳入上方规格表 / 显式声明降级 / 确认安全。

| 风险ID | 证据链 | 触发条件（精确） | 量化影响 | 严重度 | 处置 |
|---|---|---|---|---|---|
| R1 | handlers.ts:371 `clampLimit(query.limit, 50)`；PiNotesTab.tsx:43 未传 limit；PiTaskTab.tsx:162-163 传 200 | 笔记/事实 >50 条 | 第 51 条起静默截断，无分页 UI；比 Task 少 150 条容量 | 影响 | →N6/M6 |
| R2 | handlers.ts:220-222（status 非枚举回落 `active`）；store.ts:215-218 `WHERE status = ?` | facts 请求不带 status（现状） | uncertain/historical tab 恒 0 行；全部 count=active 数 ≤50 | 影响 | →M6 |
| R3 | store.ts:626 `AND f.status = 'active'`；recall.ts:127-128 uncertain 过滤 | 任何 facts 搜索 | `hits.uncertain` 恒空数组；current 上限 8+4=12（Pi.ts:198-199） | 影响 | 后端根因，本 plan 仅前端声明（见遗留） |
| R4 | PiNotesTab.tsx:116-124 / PiMemoryTab.tsx:130-138；hits 独立 state（§37/49） | 搜索态 hits 非空时删除成功 | 被删行滞留搜索结果与右栏预览，后续 PUT/DELETE 打幽灵 id | 影响 | →N7/M8 |
| R5 | PiTaskTab.tsx:143,210 有 `togglingId`；两 tab 无；handlers.ts:423/277 0 行→404 | 双击删除，第二次 DELETE 0 行命中 | 响应 404，catch 弹「网络错误」（文案与实际不符） | 影响 | →N8/M8 |
| R6 | PiMemoryTab.tsx:60-61 `if (factsRes.ok)` 跳过即沉默 | facts 端点任一非 2xx | 首载 facts 恒 `[]` 显空态、0 反馈 | 影响 | →M7 |
| R7 | ItemSearchSql.ts:228-232 `toFtsPhrase` 产出 `"…"` 短语；FTS5 引号内无转义 | 查询含 U+0022 | FTS5 syntax error→500→networkError toast；其余 `*`/`(`/`-`/`OR` 引号内均字面量安全 | 影响 | →N9/M9 |
| R8 | PiNotesTab.tsx:146/186；PiMemoryTab.tsx:224 | projectKey=`__ungrouped` / category=`—` | 两 section React key 重复（告警+reconcile 异常）/ 分组虚并 | 轻微 | →N10/M10 |
| R9 | handlers.ts:411 not_found→404；PiNotesTab.tsx:84 只特判 400 | 追加/改名时目标已被别处删除 | 404 落 catch 弹「网络错误」误导 | 轻微 | →N8/M8 |
| R10 | Pi.ts:223 `PI_NOTE_CONTENT_MAX=100_000`；store.ts:572-577 库内判长 | 现长+追加 >100,000 字符 | 400 无字符数提示；JS `.length`（UTF-16）≥ SQLite `length()`（码点），前端预检偏保守安全 | 轻微 | →N11 |
| R11 | notes/index.astro:30、memory/index.astro:30 均 `client:only="react"` | — | 无 SSR → `formatPiRelative` 无 hydration mismatch | 无 | 确认安全，无需处置 |
| R12 | PiMemoryTab.tsx:233-234,262,266；store.ts:371 `resolved_at IS NULL` | 搜索态/常态切换 | count 语义三态不一致：常态 ≤50（active）/搜索态 ≤12/评审 ≤50（不虚高但封顶） | 影响 | →M6 统一 |
| R13 | zh-CN.ts:3019-3020 既有 deleteMessage 形制 `{{title}}`；插值 `t(key,{title})`（PiTaskTab.tsx:467） | — | 新键照抄形制即可 | 无 | 已覆盖（§i18n） |
| R14 | PiTaskTab.tsx:404-406 h-14×3；notes 行 ≈52px；memory 行 ≈68px | — | notes h-14×3 匹配；memory 需 h-16×3 | 轻微 | →M1 已修正 |

**Standards 轴结论**（plan 文档自身）：硬违规 1 条——黑话「对齐」×3（标题/L8/验证节），已修正；判断项 4 条（M5 量化已补具体类名、loadFailed 非投机但需联动规格已补 N12/M11、模板验证 checkbox 豁免、删除确认三处重复见遗留）。

### 影响面

- 改动文件：`src/components/admin/pi/PiNotesTab.tsx`、`src/components/admin/pi/PiMemoryTab.tsx`、`src/shared/i18n/zh-CN.ts`、`src/shared/i18n/en.ts`、`docs/plan/featureList.md`、本 plan。
- 被牵连调用方：两 tab 的渲染路由页（`src/pages/[adminPath]/pi/notes`、`.../memory`）不改 —— 组件对外 props 不变（`PiNotesTab()` 无参、`PiMemoryTab()` 无参）。
- API 规范真源：不涉及（无端点/Schema 变更）。
- D1 查询：不涉及（无查询变更）。

### i18n 更改

新增 4 键（zh-CN §2940-2980 的 `pi.memory` / `pi.notes` 命名空间；en.ts 对应位置）：

| 命名空间 | 新键 | 用途 |
|---|---|---|
| `pi.notes` | `deleteTitle` / `deleteMessage`（含 `{{title}}` 双花括号占位） | 笔记删除确认框 |
| `pi.memory` | `deleteTitle` / `deleteMessage`（含 `{{title}}`） | 事实删除确认框 |

- 文案形制参照既有 `pi.tasks.deleteTitle` / `deleteMessage`。
- **占位符必须 `{{title}}` 双花括号**（单花括号不替换且 tsc 拦不住，项目已踩坑）。

### 上游隔离

- 上游 origin=andylxy/microfeed：`PiNotesTab` / `PiMemoryTab` 为本仓 Pi 模块自有文件（非上游核心），改动为行级插入/包裹，不重写无关行。
- 架构决策：无（纯交互增强，无需 ADR）。

### 错误处理策略

- fast-fail 保持：所有 fetch 的 `catch` 沿用现状（`showToast(t("common.networkError"),"error")`），不改错误分支。
- 删除确认把"误触即物理删"变为"二次确认后才删"（ADR-0080 物理删不可恢复，本次最关键交互修正）。
- 可选增强：`loadFailed` 分支加 `EmptyState` + 重试按钮（参照 PiTaskTab §408-417）——标注为增强项，默认做。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行跑全量。
- [x] 静态：`yarn typecheck`（**0 errors**，1094 files）、`yarn i18n:check`（passed，en/zh-CN 各 **3160** 键一致）——本轮工单链执行时跑（用户授权「按工单顺序执行」）。
- [x] 渲染验证：CDP 真浏览器逐链路 —— 见下「完成记录」。
- [x] 数据风险回归（对应 R1-R12）：①limit=200 不截断（185 行）；②memory uncertain 段 77 行非空；③搜索态删除同步；④删除无网络错误误弹；⑤含 `"` 搜索不 500；⑥追加框字符计数；⑦facts 失败出重试空态——见下。
- [ ] 只读探针：不涉及 D1。

### 完成记录（做完后补，必须绑真实证据）

- 实际改动文件（`git diff --stat HEAD`，4 src 文件）：`src/components/admin/pi/PiNotesTab.tsx`（+235 −108）、`src/components/admin/pi/PiMemoryTab.tsx`（+230 −92）、`src/shared/i18n/en.ts`（+4）、`src/shared/i18n/zh-CN.ts`（+4）。
- 证据：
  - 静态门禁：`yarn typecheck` → `Result (1094 files): 0 errors`；`yarn i18n:check` → `en / zh-CN 3160 / 3160 · i18n check passed`；`git diff --check` 无输出；raw 与 ignore-cr-at-eol numstat 逐行一致（无行尾噪音）。
  - CDP 真机验证（零依赖脚本走系统 Chrome+CDP，登录 probe-admin → 造 60 notes+60 facts → 两页链路 → 7 条回归 → 清理）：**13/13 pass**。量化：R1 渲染 **185 行**（limit=200 不截断）；R2/M6 uncertain 段 **77 行**非空（三路 fetch 生效）；N3 弹 AlertDialog 且取消不删（185 行不变）；N7/N8 删除 **185→184**、无「网络错误」误弹；N9/M9 含双引号搜索不 500；N11 追加框字符计数显示；M4 source Badge；M7/M11 facts 失败出重试空态；清理删 179 notes/180 facts。
  - commit hash：未提交（待用户决定，走 safe-git-commit）。
- 循环修复（工单执行 + code-review + CDP 全链）：T02 补 `Textarea` import；T03 坏键 `pi.memory.otherCategory`→字面量 `"—"`；T04 删未使用变量 `segments`；code-review Spec 轴 M1 骨架 6 块→spec 字面 `h-16×3`；CDP 脚本 5 处（ajax 漏 `/admin` 前缀、已登录分支、全局 aside 遮蔽笔记 aside、`lg:w-80` 冒号转义、双引号嵌套）——均脚本/笔误，非被测代码缺陷。
- 结果：plan 全部改动项落地，静态门禁 + CDP 真机验证全绿，5 张工单全 resolved。
- 遗留：①笔记正文整段覆盖编辑（后端 `content` 为追加语义、无覆盖端点，三期已判定不做）；②右栏换内联编辑器（用户已否）；③**R3 后端根因**——`searchFacts` 强制 `status='active'`（store.ts:626），搜索响应 `uncertain` 段恒空，后端修复超本 plan 层级，需单独后端任务；④**Rule of Three**——删除确认 AlertDialog 在 TaskTab/NotesTab/MemoryTab 三处各 ~25 行，后续抽 `PiConfirmDeleteDialog` 共享组件并统一 `variant="destructive"` 样式（TaskTab §474 现用 `className="bg-destructive…"`，两处做法不一致）。

## 复核补丁（2026-11-21 code-review 双轴）

复审 `PiNotesTab.tsx`，抓到 3 项，均已修：

| # | 轴 | 问题 | 修法 |
| --- | --- | --- | --- |
| 1 | Standards（硬违规） | 追加框计数注释用黑话「与后端 `PI_NOTE_CONTENT_MAX` 对齐」，违反注释规范（禁「落地 / 钉死 / 对齐」） | 改「上限取后端 `PI_NOTE_CONTENT_MAX`」 |
| 2 | Standards（判断项） | `alert-dialog` / `badge` 两个 import 排在相对路径 `./piFormat` 之后，与本文件其余 import 及 `PiMemoryTab` 的分组顺序不一致 | 归入 `@/components/ui/*` 组内按字母序，相对路径留末位 |
| 3 | Spec（实现有误） | N12 要求失败态出「加载失败」，实现把 `t("pi.notes.title")`（「笔记」）当错误标题，`pi.notes` 段缺 `loadFailed` 键 | `pi.notes.loadFailed` 补进 zh-CN / en（notes 段 15 → 16 键），失败态标题改用它 |

修后证据：i18n 双向核对 `pi.memory` 64/64、`pi.notes` 16/16（定义与引用双向零差）；`/admin/pi/notes/` 真机渲染列表 22 项、分组「项目」1 个、控制台 0 error。



> ⚠️ 状态标 ✅ 已完成前，上面「证据」必须有真实内容。没有证据 = 虚假报备，会被 `/process-log-audit` 抽查打回。
