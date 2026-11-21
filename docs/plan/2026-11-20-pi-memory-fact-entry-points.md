# 功能：Pi 记忆页补事实创建入口（新建全字段 + 待确认 / 待评审入口）

- **状态**：已完成
- **日期**：2026-11-20

## 背景（用户实测反馈）

造了 14 条事实 + 2 条评审的测试数据后，页面上能看到 `uncertain`（待确认）行与评审卡，但**界面里没有任何产生它们的路径**：

| 数据 | 现状 | 能读 | 能改 | 能产生 |
| --- | --- | --- | --- | --- |
| `pi_fact.status = uncertain` | 只能直写 sqlite | 是（待确认 tab） | 否（行内只有 active ↔ historical） | **否** |
| `pi_fact_review` 行 | 只能直写 sqlite | 是（评审卡） | 是（四动作） | **否** |

同时新建弹窗只发 `{content}` 一个字段，分类 / 来源要在建完之后点「编辑」补。用户要求：新建时就选好，不要建完再编辑。

## 落点

- 层级：`src/components/admin/pi/PiMemoryTab.tsx` + `src/shared/i18n/{zh-CN,en}.ts`
- 分层约束：纯呈现层改动，不碰 `src/server/`、不碰 D1、不新增端点 —— 三个能力后端**全部已具备**（见下节查重），不需要跨层。
- 是否新增模块：否

## 查重与扩展点（后端已具备的能力，本轮零改动）

| 能力 | 现有实现 | 结论 |
| --- | --- | --- |
| 创建时指定 `category` / `source` / `status` / `validFrom` | `piFactCreateSchema`（`src/shared/Pi.ts:232-239`）→ `createPiFactHandler`（`handlers.ts:222-229`）→ `createFact`（`store.ts:243-262`） | 前端只发 `{content}`，透传即可 |
| 编辑时改 `status` | `piFactUpdateSchema.status`（`Pi.ts:241-246`）→ `updatePiFactHandler` → `updateFact`（`store.ts:264-286`，合并语义） | 编辑弹窗无该字段，加即可 |
| 创建评审 | `piFactReviewCreateSchema`（`Pi.ts:257-262`）→ `submitPiFactReviewHandler` 无 `reviewId` 分支（`handlers.ts:333-343`）→ `createFactReview`（`store.ts:376-392`） | 前端从未调用该分支，加调用即可 |
| 端点 | `ADMIN_URLS.ajaxPiFacts()` / `ajaxPiFactReviews()` 均已存在（`src/pages/[adminPath]/ajax/pi/facts/reviews.ts`） | 不新增端点、不登记权限码、不新增 AdminPageGuards 条目 |

对照 talorys `apps/web/src/pages/MemoryPage.tsx`：
- §365-428 `MemoryEditor` 新建与编辑共用同一个弹窗，字段 = 内容 Textarea + 类别 Select；microfeed 的 category 是自由文本（64 字符上限），`AdminSelect` 单选只接受 items 内的值，会把存量自定义分类挡在外面，因此分类沿用「Input + 已有分类 Badge 快捷填入」的既有形态（与现编辑弹窗一致）。
- talorys 的评审 / uncertain 由**服务端**产生（POST /memories 返回 `{superseded, reviews}` 数量，前端只 toast `memory.mayConflict`），UI 里没有创建入口。microfeed 服务端没有冲突检测，因此本轮补手动入口，把「判定」交给用户。

## 影响面

- `src/components/admin/pi/PiMemoryTab.tsx`（990 → 约 1120 行）
  1. 新建弹窗改成「新建 / 编辑」共用弹窗，状态与编辑合并为一个 `editing` 对象（`mode: "new" | "edit"`）：内容 / 分类 / 来源 / 状态 四字段；新建带「分类候选 Badge」与「来源快捷值」，与编辑态完全一致。
  2. 状态字段用 `AdminSelect`（项目共用下拉，与 `PiTaskTab` 状态选择同一组件）：当前有效 / 待确认 / 已过时，默认当前有效。新建时选「待确认」→ POST body 带 `status: "uncertain"`，直接落进待确认 tab。
  3. 行内新增「提交评审」按钮（`GitCompare` 图标，排在 `Pencil` 之前）。常态按钮数不变：active 行 = 纠错 / 标记历史 / 提交评审 / 编辑 / 删除 = 5 个，与 talorys §186-209 的 5 个持平；historical 行 4 个；superseded 行额外多一个跳转用的 `Clock`。
  4. 提交评审弹窗：对方事实（`AdminSelect`，列同 owner 其他事实，label 取正文截断 40 字）、关系（`AdminSelect` 四选，默认 `possible_update`）、原因（`Textarea`，≤500）→ POST `ajaxPiFactReviews()`。提交成功后退出搜索态并重新拉数据，评审卡立刻出现在列表上方。
- `src/shared/i18n/zh-CN.ts` + `en.ts`：`pi.memory` 新增约 12 键（状态三值、评审弹窗 5 个字段/标题、关系四值、提交成功提示）；不删既有键。
- 不触碰：`src/server/pi/**`、`migrations/**`、`OpenApiDocument.ts`、`ApiSchemas.ts`、权限码。

## 上游隔离

- 无上游文件改动（`PiMemoryTab.tsx` 与两个 i18n 文件都是本项目自有文件）。
- 架构决策：无（纯呈现层补字段，不改数据模型与协议）。

## 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`。
- 自验用只读探针：`SELECT status, COUNT(*) FROM pi_fact GROUP BY status` 确认新建时选待确认后行数从 active 挪到 uncertain；`SELECT COUNT(*) FROM pi_fact_review WHERE resolved_at IS NULL` 确认提交评审后 +1。
- [ ] 写出对应测试（不运行）
- [ ] 只读探针数字已记录

## 待拍板（已定）

1. 提交评审的入口位置：**行内按钮**（用户选定）。active 行按钮实测 5 个（纠错 / 标记为历史 / 提交评审 / 编辑 / 删除），uncertain 与 historical 行 4 个。
2. `uncertain` 是否行内一键切换：**不加**，走新建 / 编辑弹窗的状态下拉。
3. Pi 侧写作通道（`writeFact` 支持 status、建评审工具）：**本轮不做**，另立。

## 完成记录（做完后补，必须绑真实证据）

- 实际改动文件：3 个源码 + 2 个文档
  - `src/components/admin/pi/PiMemoryTab.tsx`：990 → 1235 行。删除 `draft` / `newOpen` / `editing` 三个 state，换成 `editor: FactEditor`（`mode: "new" | "edit"` + `original` 快照）、`reviewing`、`savingEditor`、`submittingReview`；`createFact` + `saveFactEdit` 合并为 `saveEditor`；新增 `openNewFact` / `openEditorFor` / `submitReview`、`statusOptions` / `relationshipOptions` / `reviewTargetOptions` 与对应 value；行内新增「提交评审」按钮；两个弹窗合并为一个 + 新增评审弹窗；`sourceLabel` 改吃 `SOURCE_KEYS` 常量。
  - `src/shared/i18n/zh-CN.ts` / `en.ts`：`pi.memory` 段各 +16 键，48 → 64（zh-CN 3540 → 3556 行、en 3586 → 3602 行）。
  - `docs/plan/featureList.md`：新增本行；`docs/plan/2026-11-20-pi-memory-fact-entry-points.md`：本文件。
- 证据 1（i18n 三向核对，命令输出）：memory 段 zh 64 键 / en 64 键；键名集合 `diff` 退出码 0（无差异）；组件里引用的 64 个 `pi.memory.*` 键在两侧文件均命中（逐个 grep，0 缺失）。
- 证据 2（真机验证，Playwright + `127.0.0.1:4321`，1440×900 视口，登录 `probe-admin@local.test`，全部走真实 UI 与真实端点，未直写库）：
  1. 新建弹窗字段数 = 4（内容 / 分类 / 来源 / 状态；2026-11-21 补生效期后为 5，见「收尾修复」），来源 4 个快捷 Badge 在 facts 为空时也渲染；
  2. 点「助手」Badge 后 `来源` 输入框值 = `agent`；
  3. facts 非空后新建弹窗出现分类候选 Badge「工作节奏」，点击后 `分类` = 工作节奏；
  4. 状态下拉三选（当前有效 / 历史 / 待确认），选「待确认」后隐藏域值 = `uncertain`，提交后 tab 计数从 `当前有效 0 / 待确认 0` 变 `当前有效 0 / 待确认 1`，行上挂「待确认」徽章；
  5. 编辑弹窗含状态下拉，先把 active 行改成 uncertain（`当前有效 1 / 待确认 1` → `0 / 2`），再改回 active（→ `1 / 1`）：两次都是「只发 status 一个字段」，PUT 均 200，无空 body 400；
  6. 行内按钮实测：active 行 5 个（`纠错 / 标记为历史 / 提交评审 / 编辑事实 / 删除`）、uncertain 行 4 个（无纠错），与 talorys §186-209 持平；
  7. 评审弹窗：对方候选排除自身（1 条时只列另一条，2 条时列 2 条），关系四选默认 `possible_update`，原因可选；提交后「需评审」`0 → 1`，评审卡出现且「新事实 / 旧事实」正文正确（新 = 「周报改到每周四下班前提交」，旧 = 「每周五下午要交周报给组长 Lisa」）；
  8. 反向重复提交（从不确定行指向 active 行）被前端拦下，toast「这两条已有待处理的评审。」，卡片数仍为 1；
  9. 停在「当前有效」tab 提交第 2 条评审后自动切回「全部」（`tab "全部" [selected]`），「需评审」`1 → 2`，两张卡同时可见。
- 证据 3：`git diff --stat` 中 `PiMemoryTab.tsx` 的 1315 行是**上一轮未提交改动 + 本轮**的合计，本轮增量无法用该数字单独表示；本轮未提交（无 commit hash）。
- 结果：`uncertain` 与 `pi_fact_review` 两个此前只能直写库的状态，现在在界面上都有产生路径（新建时选状态 / 编辑时改状态 / 行内提交评审）；新建弹窗字段与编辑弹窗完全一致，不再需要「建完再编辑」。服务端零改动、零新端点、零新权限码。
- 遗留：
  - Pi 工具通道未做：`src/server/pi/tools.ts` 的 `writeFact` 仍只接受 content + category、status 恒 active，「助手自己判定不确定并写入」这条路要另立一项（含 `factSearch` 只查 active 的语义缺口）。
  - 服务端无自动冲突检测：本轮把「判定」交给用户，talorys 是服务端判定 + toast 提示，两者行为不同，属有意偏离。
  - 评审卡「新事实 / 旧事实」按 `createdAt` 排，`relationship` 未参与判定（哪侧是本条已用徽章标出，见下节）。
  - 真机验证在 `probe-admin@local.test` 名下留了 4 条事实（`周报改到每周四下班前提交` / `每周五下午要交周报给组长 Lisa` / `周报模板放在共享盘 03-团队 目录` / `季度复盘会定在 12 月第一个周二`）+ 3 条评审（1 条待处理）；清理 SQL：`DELETE FROM pi_fact_review WHERE owner_user_id='6022f637-cb1d-43a9-b991-d0b4498f9213'; DELETE FROM pi_fact WHERE owner_user_id='6022f637-cb1d-43a9-b991-d0b4498f9213';`

## 收尾修复（2026-11-21，用户「按建议执行修复」）

上一轮复核结尾留了两处待拍板，按建议修，均已落地：

| # | 问题 | 修法 |
| --- | --- | --- |
| 1 | 评审卡标签按 `createdAt` 排「新事实 / 旧事实」，四个动作名却以事实 id 的「本条 / 对方」为主体；从较旧那条发起评审时，卡片上看不出哪一侧是「本条」 | 卡片两侧各判一次 `id === review.factId`，命中侧挂 `Badge tone="neutral"` 文案「本条」；新增 i18n 键 `pi.memory.thisFact` |
| 2 | 新建弹窗缺「生效期」入口（`piFactCreateSchema.validFrom` 后端支持、`store.ts:249` 真写 `valid_from`、列表已显示「自 …」） | 新建态加 `<Input type="date">` + label + 留空说明；`FactEditor` 新建分支加 `validFrom` 字段，`saveEditor` 非空才发。编辑态不渲染该字段（`piFactUpdateSchema` 无 `validFrom`，摆出来会误导）。新增 i18n 键 `pi.memory.fieldValidFrom` / `fieldValidFromHint` |

证据（真机，Playwright / Chrome，1440×900，`probe-admin@local.test`，`127.0.0.1:4321`）：

- 「本条」徽章两种朝向都验：原卡（`factId` = 较新的「周报改到每周四下班前提交」）徽章落在「新事实」侧；把该卡「两条都保留」关掉后，从较旧的「每周五下午要交周报给组长 Lisa」发起评审，徽章改落在「旧事实」侧 —— 与四动作的主体（`review.factId`）一致。
- 新建弹窗字段实测 5 个（内容 / 分类 / 来源 / 状态 / 生效开始），`input[type=date]` 的 id = `pi-memory-fact-valid-from`；填 `2026-12-01` 提交，`POST /admin/ajax/pi/facts/` 返回 201，请求体 `{"content":"季度复盘会定在 12 月第一个周二","status":"active","validFrom":"2026-12-01"}`，列表行显示「手动 · 刚刚 · 自 2026-12-01」。
- 编辑弹窗实测仍 4 字段、无 `input[type=date]`：生效期不会被当成可编辑字段。
- i18n `pi.memory` 段 64 → 67 键（zh / en 各 +3，键名集合一致）；`esbuild.transformSync` 解析 `PiMemoryTab.tsx` OK。
- 未跑 `yarn typecheck` / `yarn i18n:check`（门禁由用户触发）。

## 复核补丁（2026-11-21 code-review 双轴）

双轴复审本轮改动，抓到 1 项实现缺陷 + 1 处注释失真，均已修：

| # | 轴 | 问题 | 修法 |
| --- | --- | --- | --- |
| 1 | Spec（实现有误） | `resolveReview` 成功后只 `load()`、不退出搜索态：`replace` / `merge` / `discard` 都会改事实，而搜索态的 `allFacts` 取的是 `hits` 旧快照，被删 / 被转历史的那一侧仍留在屏幕上 | 成功分支与 409 分支都先 `exitSearch()` 再 `load()`（`PiMemoryTab.tsx` 的 `resolveReview`） |
| 2 | Standards（注释失真） | 行内「提交评审」按钮旁的注释写「active 行按钮总数仍是 5 个」，但带替换链的行还会多一个 `Clock` 跳转，实际 6 个 | 注释改为「不含替换链跳转时 5 个……带替换链的行再多一个 `Clock` 跳转，共 6 个」 |

修后证据（真机，Playwright / Chrome，1440×900，`probe-admin@local.test`，`127.0.0.1:4321`）：

- 修前：搜索「周报」→ 列表 3 行收到 2 行（tab 计数仍 2/1/0/2，未跟着命中数变）。
- 点评审卡「两条都保留」→ 搜索框值回到空串、列表回到 3 行、`需评审 2 → 1`、卡片 `2 → 1`：确认 `exitSearch()` 生效，不再把 `hits` 旧快照留在屏上。
- 两页控制台 0 error（仅 React DevTools 提示）；`esbuild.transformSync` 对 `PiMemoryTab.tsx` / `PiNotesTab.tsx` 解析均 OK。


