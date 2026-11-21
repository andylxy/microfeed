# 功能：Pi 记忆页文案统一 + 分类 / 状态配色

- **状态**：已完成
- **日期**：2026-11-21

## 背景（用户两条要求）

1. 「记忆页面-新建事实改新增记忆」——页面标题、tab、侧栏都叫「记忆」，按钮却写「新建事实」，同屏两套称呼。
2. 「将分类和状态使用不同的颜色值进行表示，方便快速区分」——改前分类只在分组标题里以中性灰小字出现（`text-xs uppercase text-muted-foreground`），零色相；状态只有待确认（琥珀）与历史（灰）两色，active 不挂徽章，「全部」段里分不出哪条有效。

## 落点

- `src/components/admin/pi/PiMemoryTab.tsx`：分类色相表、分组标题、状态徽章、弹窗分类候选
- `src/shared/i18n/{zh-CN,en}.ts`：`newMemory` / `deleteTitle` 两条文案（`newMemory` 是 `newFact` 改名后的现行键）
- 纯前端：`src/server/`、D1、端点、权限码零改动

## 改动项

| # | 项 | 改法 |
| --- | --- | --- |
| 1 | 文案 | 现行键 `pi.memory.newMemory`（第二轮由 `newFact` 改名）「新建事实」→「新增记忆」（en `New fact` → `New memory`），按钮与弹窗标题共用该键；`deleteTitle`「删除事实」→「删除记忆」（en `Delete fact` → `Delete memory`），同页措辞一致 |
| 2 | 分类配色 | 新增 `CATEGORY_TONES` 六色相表（blue / violet / teal / rose / sky / fuchsia）+ `categoryTone()`：字符码 `*31 + codePoint` 累加取模 9973 再取模 6。同一分类在分组标题与弹窗候选里始终同色，刷新、切语言都不变。分组标题改为「色点 + 着色标题 + 计数」，空分类（`UNGROUPED_KEY`）保持灰色无点 |
| 3 | 状态配色 | 三值各一语义色：active = `tone="success"`（绿）、uncertain = `tone="warning"`（琥珀）、historical = 默认 neutral（灰）。active 徽章只在「全部」段挂；单状态段（当前有效 / 待确认 / 历史）整列同值不挂，避免刷屏 |
| 4 | 弹窗候选 | 分类候选徽章改用分组标题同款色相（`cn("border", categoryTone(value).badge)`），点之前就知道会落到哪个分组；来源候选保持 neutral |

分类色相刻意避开状态用的琥珀与中性灰，两类标签不撞色。

## 完成记录

- 实际改动文件：4 个源码 + 2 个文档
  - `src/components/admin/pi/PiMemoryTab.tsx`：新增 `CATEGORY_TONES` / `CATEGORY_TONE_KEYS` / `categoryTone`（55 行）、分组标题重写、状态徽章三值分支、弹窗分类候选上色
  - `src/shared/i18n/zh-CN.ts` / `en.ts`：各 2 条文案
  - `src/shared/RbacPermissionDocs.ts`：`pi.manage` 的说明文案「新建 / 编辑 / 删除事实」→「…删除记忆」，与同段 `pi.notes.manage`「删除笔记」等写法一致（只改说明字符串，权限码本身未动）
  - `docs/plan/featureList.md`：本行；本文件
- 证据 1（真机，Playwright / Chrome，1440×900，`probe-admin@local.test`，`127.0.0.1:4321`）：
  - 文案：页头按钮 = 「新增记忆」、弹窗标题 = 「新增记忆」、行尾删除确认标题 = 「删除记忆」，确认框正文 `role=alertdialog` 命中。
  - 分组标题计算样式：「工作节奏」文字 `oklch(0.488 0.243 264.376)`（blue-700）+ 圆点 `oklch(0.623 0.214 259.815)`（blue-500）；「杂事」文字 `oklch(0.518 0.253 323.949)`（fuchsia-700）+ 圆点 fuchsia-500；空分类组无圆点、文字保持 `rgb(102,112,133)`（muted-foreground）。
  - 状态徽章计算样式：当前有效 = 绿 `oklch(0.508 0.118 165.612)` + `oklab(…,0.1)` 淡底；待确认 = 琥珀 `oklch(0.555 0.163 48.998)`；历史 = 灰 `rgb(102,112,133)` + `rgb(241,244,247)` 底。
  - 「全部」段：3 个 active 徽章 + 1 个待确认徽章；切到「当前有效」段：3 行、0 徽章（单状态段不刷屏）。
  - 弹窗内分类候选：「工作节奏」蓝、「杂事」品红；来源候选「手动 / 助手 / 导入 / 远端」保持中性灰。
  - 为验证灰色徽章，对「周报改到每周四下班前提交」走「标记为历史 → 历史段读到灰徽章 → 恢复」往返，复盘后 `当前有效 3 / 待确认 1 / 历史 0`，与改前一致。
- 证据 2：`esbuild.transformSync` 解析 `PiMemoryTab.tsx` OK；`git diff --check` 无输出；未跑 `yarn typecheck` / `yarn i18n:check`（门禁由用户触发）。
- 结果：同页措辞统一为「记忆」；分类按名取稳定色相、状态三值语义色，两类标签不撞色；「全部」段能一眼分出有效 / 待确认 / 历史。
- 遗留：
  - 分类色相按名字 hash，分类超过 6 个必然重色（两个不同分类可能同为蓝）。要「每类唯一色」得扩色相表或按出现顺序分配，后者会让同一分类随列表变化换色，未采用。
  - 引入 Tailwind 调色板 blue / violet / teal / rose / sky / fuchsia 六个色相；`badge.tsx` 注释里「不引入新色值」的约定针对状态色，分类色属新增需求，未扩展 `BadgeTone` 类型。
  - 深色模式只按 `dark:text-*-300` 变体配置，未在深色主题下真机走查。

## 第二轮 code-review 修复（2026-11-21）

审查基准点仍为 `HEAD`（`e52a124`），工作区未提交。两条轴各查出问题并逐条修完。

| # | 轴 | 问题 | 处置 |
| --- | --- | --- | --- |
| 1 | Standards（硬） | `PiMemoryTab.tsx` 头注释写「内联状态徽章（只为 historical / uncertain 挂，active 不挂）」，与上一轮改成「active 在全部段挂」冲突 | 注释改为「uncertain / historical 常挂，active 只在「全部」段挂」 |
| 2 | Standards（硬） | 同段注释写「字段 = 内容 / 分类 / 来源 / 状态」，漏了新建态的生效期 | 补「新建时多一个生效期（编辑接口不收该字段）」 |
| 3 | Standards（判断题） | Duplicated Code：`UNGROUPED_KEY` 与「Map 分组 + locale 排序」在 `PiMemoryTab` / `PiNotesTab` 各一份 | 新增 `piGrouping.ts`（`UNGROUPED_KEY` + `groupByKey`），两页共用 |
| 4 | Standards（判断题） | Duplicated Code：删除确认 AlertDialog 在 `PiTaskTab` / `PiNotesTab` / `PiMemoryTab` 各写一份 | 新增 `PiDeleteDialog.tsx`，三页共用；TaskTab 原有的 spinner 一并带上 |
| 5 | Standards（判断题） | Repeated Switches：状态徽章三层 if 级联，且缺省分支落在 `uncertain`（将来加第四态会静默显示成「待确认」） | 换成 `STATUS_TONES: Record<PiFactStatus, BadgeTone>`，与 `FACT_STATUS_KEYS` 同形，一处表达式渲染 |
| 6 | Standards（判断题） | Mysterious Name：旧键 `pi.memory.newFact` 的值已是「新增记忆」 | 键改 `newMemory`（zh/en 各 1 处 + 组件 2 处引用） |
| 7 | Spec（实现有误） | `PiNotesTab.search` 无过期响应保护：连按两次搜索，先发的响应后到会覆盖新结果 | 加 `AbortController` + `searchAbort.current !== controller` 比对丢弃过期响应；卸载时 abort |
| 8 | Spec（实现有误） | `PiNotesTab.createNote` 无在途守卫：后端无标题唯一约束，双击建出两条同名笔记 | 加 `creating` state，守卫 + 按钮 `disabled` |
| 9 | Spec（实现有误） | `PiNotesTab` 每行渲染都调一次 `piRelativeLabels(t)`（22 行 = 22 次建对象） | 提到 `useMemo`，与 `PiMemoryTab` 的 `labels` 同形 |
| 10 | Spec（实现有误） | `PiNotesTab` 搜索框只有 placeholder，无 `aria-label`（记忆页有） | 补 `aria-label` |
| 11 | Spec（实现有误） | `PiNotesTab` 未分组组标题显示「项目」（`pi.notes.project` 是输入框占位文案） | 新增 `pi.notes.ungrouped`「未分组 / Ungrouped」，组标题改用它 |
| 12 | Spec（实现有误） | `PiMemoryTab.focusedId` 永不清除：从替换链跳过去后高亮环常驻，看起来像选中态 | 2.5s 后自动清除（`useEffect` + `setTimeout`），变成「刚跳到这儿」的临时提示 |
| 13 | Spec（部分完成） | 上一轮只把「新建事实」改成「新增记忆」，同页 `edit`「编辑事实」、`actionReplace`「采纳对方事实」、四条空态、`correctExplain` / `correctConflict` / `restoreHint` 仍写「事实」 | zh 13 条 / en 13 条统一为「记忆 / memory」（含 `errors.pi.reviewResolved` 英文措辞） |
| 14 | Spec（实现有误） | 新建成功后无任何反馈（编辑有 toast「已保存」） | 两条路径共用一句 `pi.memory.saved`，新建后也能看出成功 |

- 本轮改动文件 7 个：新增 `src/components/admin/pi/piGrouping.ts`、`src/components/admin/pi/PiDeleteDialog.tsx`；改 `PiMemoryTab.tsx`、`PiNotesTab.tsx`、`PiTaskTab.tsx`、`src/shared/i18n/zh-CN.ts`、`src/shared/i18n/en.ts`。
- 证据 1（真机，Playwright / Chrome，1440×900，`probe-admin@local.test`，`127.0.0.1:4321`）：
  - `/admin/pi/memory/`：页头按钮「新增记忆」；4 行 4 个状态徽章（3 绿 `oklch(0.508 0.118 165.612)` + 1 琥珀 `oklch(0.555 0.163 48.998)`）；3 个分组标题带色点、「—」组无点；行尾删除 → `role=alertdialog` 文本「删除记忆确定删除「周报改到每周四下班前提交」吗？删除后无法恢复。」，按钮 取消 / 删除。
  - `/admin/pi/notes/`：组标题显示「未分组」；搜索「周报」命中 5 条 → 换「不存在的关键词zzz」→ 0 条 → 清空输入 → 回到 5 条（验证退出搜索态）；删除 → `role=alertdialog` 文本「删除笔记确定删除「PROBE_REL」吗？…」。
  - `/admin/pi/tasks/`：新建「复核删除对话框」→ 打开编辑 → 删除 → 确认框「删除任务确定删除「复核删除对话框」吗？…」→ 确认后行消失（测试数据净零）。
  - 三页控制台：本轮 4 份日志 0 error / 0 warn（编辑中间态出现过一次 `AlertDialog is not defined`，随导入补回消失，非最终状态）。
- 证据 2：`esbuild.transformSync` 解析 5 个文件（两组件 + `PiTaskTab` + 两个新文件）全 OK；`git diff --check` 无输出；i18n `pi.memory` 67/67、`pi.notes` 17/17，键名集合双向零差，定义与引用双向零差。未跑 `yarn typecheck` / `yarn i18n:check`（门禁由用户触发）。
- 已处理（第三轮，同日）：404 / 409 的收尾重复已抽成 `useStaleWriteSettler`，覆盖记忆页 5 处 + 笔记页 2 处，见下节。

## 第三轮修复（2026-11-21）：404 / 409 收尾统一

上一轮标为「故意未抽」的重复，本轮按审查建议处理。逐个数过是 **7 处**（记忆页 5 + 笔记页 2）：

| # | 位置 | 状态码 | 文案键 | 要收的面板 |
| --- | --- | --- | --- | --- |
| 1 | `PiMemoryTab.submitCorrection` | 409 | `pi.memory.correctConflict` | `correcting` |
| 2 | `PiMemoryTab.saveEditor`（编辑分支） | 404 | `errors.pi.notFound` | `editor` |
| 3 | `PiMemoryTab.submitReview` | 404 | `errors.pi.notFound` | `reviewing` |
| 4 | `PiMemoryTab.changeStatus` | 404 | `errors.pi.notFound` | 无（`busyId` 由 `finally` 放开） |
| 5 | `PiMemoryTab.resolveReview` | 409 | `errors.pi.reviewResolved` | 无 |
| 6 | `PiNotesTab.appendToNote` | 404 | `errors.pi.notFound` | `appending` |
| 7 | `PiNotesTab.renameNote` | 404 | `errors.pi.notFound` | `renaming` |

- 抽法：新增 `src/components/admin/pi/piStaleWrite.ts`（33 行），导出 `useStaleWriteSettler(load, exitSearch)`。返回的函数命中 404 / 409 时依次做「弹错误文案 → `reset?.()` → `exitSearch()` → `load()`」，返回 `true` 让调用方直接 `return`；其它状态返回 `false`，交回原来的 `throw`。
- 文案在调用处 `t()` 算好后作为 `message` 传入，不传键名：`scripts/check-i18n.ts` 按 `t("字面量")` 扫引用，键挪进参数会从扫描里消失，拼错的键就没人拦。
- 差异留在调用处当参数：哪一句文案、收哪个面板各写一行，控制流仍在调用方手上。
- 分支行数：记忆页 5 处 30 行 → 7 行（`submitCorrection` 因折行占 3 行，其余各 1 行）；笔记页 2 处 12 行 → 2 行。
- `PiNotesTab` 原先没有「退出搜索态」函数，本轮补 `exitSearch()`（abort 在途搜索 + 清空 `query` + `hits` 归零），并把「清空输入即退出搜索态」的 `useEffect` 改成调用它，去掉一份重复实现。
- 两个 `DELETE` 的 404 都不走 helper：`removeFact` / `removeNote` 里 404 是「目标已不在」的幂等收尾，不弹错。
- 行为变化 4 处（此前这些分支只弹提示、不重拉或不退搜索态）：`submitReview`、`changeStatus` 命中后也退出搜索态；`appendToNote`、`renameNote` 命中后补上 `load()`，删掉的笔记不再留在屏上。
- 证据：`esbuild.transformSync` 解析三个文件全 OK（`PiMemoryTab.tsx` 产物 41,033 字节、`PiNotesTab.tsx` 16,065、`piStaleWrite.ts` 404）；`git diff --check` 无输出；未跑 `yarn typecheck` / `yarn i18n:check`（门禁由用户触发）。

## 第三轮补充（2026-11-21）：笔记页成功路径也退搜索态

记忆页的写操作成功路径本来就统一 `exitSearch()`，笔记页没有。搜索态下左栏与详情都取 `source = hits ?? notes`，写成功后只 `load()` 改的是 `notes`，界面继续显示 `hits` 旧快照。

| # | 位置 | 搜索态下的症状 |
| --- | --- | --- |
| 1 | `PiNotesTab.createNote` | 新建的笔记不在旧命中里，左栏看不见它 |
| 2 | `PiNotesTab.appendToNote` | 详情与预览停在被追加前的内容 |
| 3 | `PiNotesTab.renameNote` | 左栏与详情都显示改名前的标题 |

- 改法：三处成功路径各加一行 `exitSearch();`，位置在关弹窗之后、`load()` 之前；三个 `useCallback` 依赖数组补 `exitSearch`。
- 判定依据：退出搜索态看到的是完整列表，比留在过期命中里更接近真实状态；记忆页已是这个口径。
- 未动：`removeNote` 仍是在 `hits` 里就地过滤被删行、保留搜索态 —— 连删多条命中时不用每次重新搜索，与上面三处不是同一诉求。
- 证据：`esbuild.transformSync` 解析 `PiNotesTab.tsx` OK（产物 16,161 字节）；`git diff --check` 无输出；未跑 `yarn typecheck` / `yarn i18n:check`（门禁由用户触发）。

## 第四轮（2026-11-21）：按钮英文、元信息时间、新记忆跳转

### 1. 「新增记忆」显示英文

- 用户报的是 `pi.memory.newFact` 只显示英文。事实：这个键已经不存在了；现行键 `pi.memory.newMemory`（第二轮改名），zh-CN.ts:2942 =「新增记忆」、en.ts:2965 = `New memory`，组件在 PiMemoryTab.tsx:964 与 :1062 引用它。
- 真机根因不是翻译缺失，而是**语言菜单与实际语言不同源**：`AdminLanguageMenu` 原用 `currentAdminLanguage()` 只读 localStorage（未设偏好时默认 `en`），i18n 初始化 `detectBrowserLanguage()` 却按 localStorage → cookie → 服务端渲染的 `documentElement.lang` → navigator 判定。实测未设偏好时页面是中文、菜单却勾在 English；再点一次 English 就把偏好真写成 `en`，整页变英文，按钮随之变 `New memory`。
- 修法：`AdminLanguageMenu` 改调 `detectBrowserLanguage()`，与 i18n 同源；`storage` / `ADMIN_LANGUAGE_CHANGE_EVENT` 监听保留。
- 真机证据：修前菜单 `English checked=true`、按钮「新增记忆」；修后菜单 `中文 checked=true`、按钮仍「新增记忆」，页面 `documentElement.lang=zh-CN`、localStorage 与 cookie 均无偏好。若用户当前真在英文态，点顶部语言按钮选「中文」即可。
- 同页另一处英文原值：纠错生成的新事实 `source='correction'` 不在 `SOURCE_KEYS` 四种已知来源里，中文界面会原样显示 `correction`。补第 5 个映射 `sourceCorrection`（zh「纠错」/ en `Correction`），`pi.memory` 段 67 → 68 键，zh/en 双向零差。

### 4. 分类候选底色太淡

- 用户反馈「新增或编辑的分类只有 4 个有背景颜色，另外的没有」。原因：六个色相的 badge 底色原本都是 `bg-*-500/10`（10% 透明），sky `oklch(0.685 -0.091 -0.142 / 0.1)`、teal `oklch(0.704 -0.140 -0.006 / 0.1)` 在浅色主题下几乎与白底一致，视觉上等于没底色；不是漏了 class。
- 改法：`CATEGORY_TONES` 六个 badge 的底色 10% → 20%、边框 25% → 40%，文字色不变。分组标题的色点本来就是 `bg-*-500` 实心，不受影响。
- 真机证据（Playwright / 1440×900 / probe-admin）：用用户账号同名分类造 5 条临时事实，打开新增弹窗量 `getComputedStyle`——习惯 violet `oklab(.../0.2)`、事实 rose `oklab(.../0.2)`、偏好 sky `oklab(.../0.2)`、规则 teal `oklab(.../0.2)`、项目 violet `oklab(.../0.2)`，5/5 都有可见底色与 40% 边框；弹窗其余来源候选仍是 `bg-muted` 灰底（刻意不加彩色，避免与分类撞色）。临时数据 5 条已删，测试账号回到 4 条事实，DB 备份已删。
- 已知限制：`习惯` 与 `项目` 的 hash 都落 violet（6 色相装 5 个分类仍会撞色），分类超过 6 个必然重色，维持既定取舍。

### 5. 来源五值上色（同一色系的色位偏移）

- 用户要求「手动 / 助手 / 导入 / 远端 / 纠错 同样要上色，同一个色系可以色位进行变化偏移，不用同一个色」。
- 分类候选列的色相是 indigo 之外的六色，来源另起 **indigo 单一色系**，按明度档位 500 / 600 / 700 / 800 / 900 给五个值各一色：底色 20% + 边框 40%（与分类徽章同规格），文字色同档位或更深，深色模式配 `dark:text-indigo-100~300`。
- 两处生效：① 新增/编辑弹窗的来源快捷候选 Badge（`SOURCE_TONES[key].badge`）；② 列表元信息行的来源文字（`sourceLabel` 按来源包一层带色 `span`）。自定义来源值仍原样显示、不上色。
- 真机证据（Playwright / 1440×900）：弹窗 5 个候选 `getComputedStyle` 的背景亮度 `oklab L` = 0.585 / 0.511 / 0.457 / 0.398 / 0.359 递减，色相角 277–281 同属 indigo；列表元信息「手动」`text-indigo-500` 计算色 `oklch(0.585 0.233 277.117)`、「助手」`text-indigo-600` 为 `oklch(0.511 0.262 276.966)`；控制台 0 error。

### 6. 分类的存放位置（用户问，本轮未改）

- 分类不是硬编码选项：存在每条事实自己的 `pi_fact.category` 自由文本列（`migrations/0204_seed_pi_facts_notes.sql:29`）。弹窗里的候选来自 `categoryOptions`（`PiMemoryTab.tsx:794-801`），从当前账号全量 facts 的 category 去重收集、最多 8 个。「项目 / 习惯」是先前写入某条事实的值，不在任何配置表里。
- `SOURCE_KEYS` 与 `SOURCE_TONES` 才是前端硬编码的五值映射；后端 `source` 同样是自由文本，未知值原样显示。
- `settings` 表是通用 KV（`0001_initial.sql:29`：`category VARCHAR(20) PRIMARY KEY, data TEXT`），现有用途是站点设置 / API key / theme / 审核配置，没有分类或来源的条目。
- 是否迁到 settings KV 动态管理：本轮**未实施**，方案见回复，等用户确认。

### 2. 元信息行各段怎么产生（`助手 · 12天前 · 自 2026-10-11 · 至 2026-11-08 · 新记忆`）

该行由 `PiMemoryTab.renderFact` 的四个片段拼成（PiMemoryTab.tsx:640-657）：

| 显示 | 来源 | 谁写入 | 怎么改 |
| --- | --- | --- | --- |
| 助手 | `pi_fact.source` = `agent` → `SOURCE_KEYS` → `t("pi.memory.sourceAgent")`（PiMemoryTab.tsx:171、:609）；映射外的自由文本原样显示（纠错写入的是 `correction`，会直接显示英文） | 新建弹窗「来源」；纠错固定写 `correction` | 新建时填；已有行用「编辑记忆」改「来源」 |
| 12天前 | `updated_at` 经 `formatPiRelative`（piFormat.ts），是**最后变动时间**，状态切换也会刷新 | 每次写操作 | 随写操作更新，没有单独编辑入口 |
| 自 2026-10-11 | `valid_from` 前 10 位；创建时取当前时间，或新建弹窗「生效开始」显式给 | `createFact`（store.ts:241-254） | 新建时填「生效开始」；PUT 的 `piFactUpdateSchema` 无该字段，编辑态刻意不渲染 |
| 至 2026-11-08 | `valid_until` 前 10 位；缺项不渲染 | 纠错 `correctFact`（store.ts:286-306）与评审「采纳对方记忆 / 并入本条」`supersedeFact`（store.ts:316-321）写当前时间 | 界面没有单独字段，只能通过纠错 / 评审动作产生 |
| 新记忆 | `superseded_by` 指向的目标在已加载列表里找到时才渲染的按钮（文案 `pi.memory.newer`） | 同上两个动作写 `superseded_by` | 不可手填；「标记为历史 / 恢复」只改 status，不写这个字段 |

用户举例那条是 `pi_fact` 中 `sd000000009`（`owner_user_id` = 用户本人，历史态，`superseded_by=sd000000008`，`valid_from=2026-10-11 15:06:35`、`valid_until=2026-11-08 15:06:35`），与目标 `sd000000008`（当前有效）同属一个账号。

### 3. 「新记忆」点了像没反应

- 原因：原实现先 `setFilter("all")`，再用 `setTimeout(0)` 找元素滚动；从「需评审」等空段切到 all 时，定时器可能早于 React 提交，找不到元素就静默落空。高亮只保留 2.5s，加上 `scrollIntoView({block:"nearest"})` 有时几乎不滚动，看起来像链接失效。
- 修法：`focusFact` 只改 state；滚动与 4s 高亮清理由 `useEffect([focusedId, filter, allFacts])` 完成，目标行渲染出来后再 `scrollIntoView({block:"center", behavior:"smooth"})`。`allFacts` 的 `useMemo` 上移到该 effect 之前，避免依赖数组撞 TDZ。
- 真机证据（Playwright / 1440×900 / 复核数据）：点击前 `main.scrollTop=0`；点击后 `main.scrollTop=179`、目标行 y=694（视口 900，居中）、`class` 含 `ring-2 ring-ring`。复核造的 1 条纠错新事实已删除，测试账号恢复 4 条事实，临时 DB 备份已删。
- 证据：`esbuild.transformSync` 解析 `PiMemoryTab.tsx` / `AdminLanguageMenu.tsx` / 两份 i18n 全 OK；`pi.memory` 68/68 键双向零差；浏览器重载后 0 error；`git diff --check` 无输出。

## 门禁结果（用户手动触发，2026-11-21 09:16–09:19）

按 `.microfeed-gate-subset` 跑全套 8 项，首轮 2 处 FAIL，修完重跑全 PASS：

| 检查项 | 结果 | 量化指标 |
| --- | --- | --- |
| ADR | PASS | 84 ADR files / 84 unique numbers / 895 production files |
| 迁移 | PASS | 205 migration files，103 frozen（0001–0107），0108–0209 连续 |
| 布局 | PASS | `src/server/` 32 顶层项全在白名单 |
| 端点 | PASS | 30 handlers：5 public（豁免）+ 25 AppBookRequest |
| D1 全表扫描 | PASS | 492 语句 / 0 大表全扫 / 0 索引全扫 / 0 TEMP B-TREE / 0 累计行 / 0 字节 |
| i18n 镜像 | PASS | en / zh-CN 3204 / 3204，referenced 2591，0 unresolved |
| 类型检查 | PASS | 1097 files，0 errors / 0 warnings / 9 hints |
| 改动相关单测 | PASS | 3 文件 / 29 测试全过（`pi-i18n-keys` 9 + `server/admin-language` 14 + `i18n` 6） |

首轮两处失败与处置：

1. `i18n:check` FAIL：`piStaleWrite.ts` 注释里写了 `t("字面量")` 举例，被 `check-i18n.ts` 当成真实引用，报 unresolved key「字面量」。注释改成「t 调用里的字符串字面量参数」，不写带引号的调用形式。
2. `yarn typecheck` FAIL：`PiMemoryTab.tsx:153` `CATEGORY_TONES[CATEGORY_TONE_KEYS[sum % len]]` 在 `noUncheckedIndexedAccess` 下下标结果带 `undefined`（ts2538）。改成先取 `key` 并加非空断言（取模结果必在范围内），重跑 0 error。

`wrangler types` 生成的 `src/worker-configuration.d.ts` 未产生工作区改动；9 hints 全是既有的 `document.execCommand` 弃用与测试里无副作用的 `await`，不在本轮范围。
