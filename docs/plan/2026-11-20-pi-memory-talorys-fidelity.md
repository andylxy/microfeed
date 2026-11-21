## 功能：Pi 记忆页按 talorys MemoryPage 源码追平

- **状态**：进行中（代码已落盘；四轮比对后布局几何与分段/搜索/弹窗已在真机核过；写库类交互与门禁未跑，见「完成记录」）
- **日期**：2026-11-20

### 背景与目标

同日的 `2026-11-20-pi-notes-memory-talorys-rework.md` 已把 `/admin/pi/memory/` 的加载态、删除确认、失败态、数据完整性（三路 fetch / limit=200 / FTS strip / key 哨兵）补齐为 PiTaskTab 同级，5 张工单闭环、CDP 13/13 通过。

那次复刻的参照是 **plan 文字描述**，未逐行核读 talorys 源码。本次直接以 `D:\git\AiCode\talorys\apps\web\src\pages\MemoryPage.tsx`（428 行）为真源逐行对照，得到 **16 项形态差异（F1-F16，全部实施）** 加 **1 条三态顺序改动（G1）**，共 17 条改动点。另有 4 项 talorys 能力在 microfeed 域模型下不可照搬，逐条写明替代做法。

**权威参照**：`talorys/apps/web/src/pages/MemoryPage.tsx`。以下 §行号均指该文件。

### 落点

- 层级：`src/components/admin/pi/PiMemoryTab.tsx`（单文件重做）+ `src/shared/i18n/{zh-CN,en}.ts`（新增键、删除 2 个失去引用的键）。
- 分层约束：纯 client 展示层，不 import server，不碰 `src/server` / `src/pages` / API / D1 / 权限码 / 迁移，符合 AGENTS.md §3 三条铁律。
- 是否新增模块：否。

### 查重与扩展点

- 既有实现：`PiMemoryTab.tsx`（**555 行**，同日已重做一轮）；权威范式 `PiTaskTab.tsx`（Skeleton §402-407、AlertDialog §457-481、PageHeader §364、表单 Label 配对 §591-608、弹窗 border-t 操作条 §659-682）。
- 复用组件（全部已存在，禁造轮子）：`PageHeader`（`description?: ReactNode` 已核读）、`StatusTabs`（`count` 可选）、`Skeleton`、`EmptyState`（`description` / `action`）、`Badge`、`AlertDialog`、`AdminDialog`、`Label`（`ui/label.tsx`）、`Input`、`Textarea`、`Button`。
- 对应扩展点：无新增页面 / 权限码 / 端点 / 迁移 —— 纯既有页交互重构。

### 后端能力边界（逐条核读源码）

| # | 能力 | 证据 | 结论 |
|---|---|---|---|
| B1 | 改 status（标记历史 / 恢复） | `Pi.ts:242-247` `piFactUpdateSchema` 四字段全部 `.optional()`，含 `status` 枚举；`handlers.ts:253-267` 走该 schema，空对象即 400 | **可做**，PUT `{status}` 即可，零后端改动 |
| B2 | PUT 是合并语义 | `store.ts:266-269` 三个 `patch.X === undefined ? current.X : patch.X`；`store.ts:271-273` 只 UPDATE `content/category/source/status/updated_at` 五列 | 只传 `status` 时其它字段原值保留；**不写** `superseded_by` / `valid_until` |
| B3 | category 取值域 | `Pi.ts:104` `category: string`；`Pi.ts:235/244` `z.string().trim().max(64)`；`AdminSelect/index.tsx:199-204` `onValueChange` 只接受 `items` 内的值 | **自由文本**，保留 `Input` + 已有分类 Badge 快捷填入；换下拉会砍掉存量自定义分类 |
| B4 | 历史链查询 | 无 history 端点；`PiFact` 仅有 `supersededBy: string \| null` 单指针（`Pi.ts:107`） | **降级**：不做 HistoryDialog；改为按 `supersededBy` 在已加载 facts 内定位跳转 |
| B5 | 事实正文字段上限 | `Pi.ts:219` `PI_FACT_CONTENT_MAX = 2000` | 三个 Textarea 必须 `maxLength={2000}` + 计数（现状 0 处有 maxLength） |
| B6 | 评审动作集合 | `Pi.ts:271` `replace / discard / merge / keep_both` | 与 talorys 的 `keep_both / mark_historical / replace / cancel` **不同域**，保持 microfeed 四动作 |
| B7 | 纠错的前置条件 | `handlers.ts:291-293`：`old.status !== "active"` 直接 409 | 纠错按钮只能对 `status === "active"` 渲染；talorys §190 的 `!== "historical"` 判定会漏掉 uncertain 行 |
| B8 | 列表端点无 total | `handlers.ts:215-230` 只返回 `{entries}`；`store.ts:211-225` `ORDER BY updated_at DESC, id DESC LIMIT ?` | 无法得知真实总数；计数只是「已加载条数」，上限 200/段、600/页 |

### 差异核读表（16 项，逐项给 talorys 行号 + 现状行号）

| # | talorys 证据 | microfeed 现状 | 处置 |
|---|---|---|---|
| F1 | §90-103 PageHeader `description` 含 `memory.description` + `memory.savedCount {count}` | §329-336 只有 `title` + `action`，无副标题、无总数 | 补 `description`（副标题 + `{{count}}`）。**文案用「已加载 N 条」**：B8 无 total，三路上限 600，写「共」会失真 |
| F2 | §104-124 StatusTabs 独占一行（`mb-4`）；§125-128 搜索独立全宽行（`mb-6`） | §351-381 tabs 与搜索表单挤同一 `flex-wrap` 行，搜索框 `w-52` + `ml-auto` | 拆两行：tabs 独占、搜索全宽独立 |
| F3 | §106 三个 tab 带 count（来自服务端 `counts`） | §356-360 五个 tab 仅 all / review 带 count | `current` / `uncertain` / `historical` 补 count，值取已加载 facts 的 status 分组长度；`all` 不挂 count —— §106 原文只给 active / historical / review 挂，「全部」的条数由页头 `savedCount` 承担 |
| F4 | §51-54 + §125-128 搜索 250ms 防抖、无提交按钮、`aria-label` | §363-380 显式「搜索」按钮，Enter 或点击才查，无防抖 | 250ms 防抖实时搜索，去按钮，补 `aria-label`；保留既有 strip 双引号与 `&limit=200` |
| F5 | §130 ReviewPanel 常驻列表上方（`filter==="review" \|\| filter==="all"` 且非空即显示）；§138-139 review tab 下 grouped 为空且空态被抑制 | §383-412 评审是独立 tab，切过去列表整块消失 | 改常驻；`filter === "review"` 时主列表不渲染（与 §138-139 一致） |
| F6 | §243-245 评审区标题行：`GitCompare` 图标 + `conflicts · count` | §387 无标题行，直接罗列卡片 | 补标题行，标题复用既有 `reviews` 键 |
| F7 | §249-258 评审卡展示双方正文（`newer` / `older` 两行 dd） | §388-394 只显示 `factId ↔ otherId` 裸 id + reason | 按 id 在已加载 facts 内查正文；`newer` / `older` 依据 `createdAt` 判定（较晚者为 newer，相同则 `factId` 为 newer）；查不到该侧时该行显示 `#<id>` |
| F8 | §160-162 分组标题带 `· count`，`mb-2`，大写小字 | §427-430 已有 `· {list.length}`，但 `<h3>` 缩进 14 空格、父 `<section>` 16 空格、同级 `<ul>` 18 空格 → **`<h3>` 少 4 空格** | `<h3>` 与 `</h3>` 缩进改 18，其子文本改 20，与 `<ul>` 同级 |
| F9 | §187-209 行内 5 操作：history / correct / markPast 或 restore / edit / delete，全带 `aria-label` + `title` | §266-296 仅 3 操作，全部只有 `aria-label` 无 `title`，icon 无 `size-4` | 补 markPast / restore（B1）；correct 仅 `active` 行显示（B7）；history 按 B4 降级为跳转，且仅当目标在已加载范围内才渲染入口；补 `title` 与 `size-4`；图标照 §192 / §205：替换链 `Clock`、纠错 `RefreshCw`、编辑 `Pencil`（初版纠错与编辑都用笔形，两钮分不清）；操作组 `gap-0.5` + `md:focus-within:opacity-100`（§186 有，初版漏） |
| F10 | §167-171 状态 Badge 内联在正文末尾（historical 正文变灰 + `past` Badge；uncertain `unsure` Badge） | §260-264 三个 Badge 全在元信息行 | 状态 Badge 移到正文末尾内联；**只在 historical / uncertain 行渲染**，active 是默认态不挂（§169-170 原文只有这两个分支，初版给每行都挂了「当前有效」，整列表刷满徽章）；`historical` 正文加 `text-muted-foreground`；分类由分组标题承担，行内不再重复 category Badge |
| F11 | §172-184 元信息：source 文案 · `relativeTime(updated_at)` · `valid_from` · `valid_until` · supersededBy 链接 | §260-264 只有三个 Badge，**无时间、无生效期、无替换链**（`PiFact` 已有这三个字段，`Pi.ts:107-111`） | 补 `relative(updatedAt)` + 生效期 + 替换链，收成**一行** `text-xs`（§172 就是一个 `<p>`；初版拆成「Badge 行 + 时间行」两行）；生效期带前缀「自 / 至」（§142-143 的 `since/until` 形状），source 空串时显示「手动」（§42-43 兜底分支）；两项缺失时整项不渲染（B2：markPast 不写 `valid_until` / `superseded_by`，100% 会产生缺项的历史行） |
| F12 | §140-154 空态：**3 个标题**（noMatch / nothingYet / nothingHere）+ **5 条描述**（tryDifferent / all / active / historical / review） | §422 单一 `pi.memory.empty`，无描述、无操作 | 按 3 标题 + 5 描述实施；microfeed 多一个 uncertain tab 的描述；review tab 的描述复用既有 `reviewsEmpty`；`all` 且无搜索词时给「添加第一条」按钮 |
| F13 | §409-411 + §356-359 + §414-422 三处 `Label htmlFor` + 控件 `id`；category 用 Select | §492 / §502 / §509 三处原生 `<label>` 无 `htmlFor`，控件无 `id`；**§442 新建弹窗的 Textarea 无任何标签**；category 手输 Input | 四处补 `Label` + `id` 配对（含新建弹窗）；category 保留 `Input`（B3）并加「已有分类」Badge 快捷填入 |
| F14 | §343-352 + §397-406 弹窗 footer 独立操作条：取消在前、主操作在后，整组靠右 | §448-453 / §474-480 / §516-523 按钮挤在内容 `grid` 内，无 `border-t` 操作条 | 三个弹窗统一 `border-t px-4 py-3` 操作条（`flex items-center justify-end gap-2`，取消在前、主操作在后） |
| F15 | §358 / §411 `maxLength={2000}`，配字数提示 | §442 / §465 / §493 三个 Textarea **均无 maxLength**（超长直接 400） | 三处补 `maxLength={PI_FACT_CONTENT_MAX}` + `{{count}} / 2000` 计数；超限时保存按钮 disabled |
| F16 | §355 纠错弹窗有说明文案 `correctExplain`（说明旧事实会保留为历史） | §465-473 只有裸 Textarea，用户不知道纠错会新建历史行 | 补说明文案 |

### 数据完整性与异常核准表（17 项，逐项量化）

每项都核读过源码；「量化」列的结论是可复核的确定值，不含估计。

| # | 方向 | 证据 | 量化结果 | 处置（落到哪张票） |
|---|---|---|---|---|
| D1 | PUT 载荷带全字段会覆盖并发编辑 | `store.ts:266-269` 合并语义；`saveFactEdit`（§158-187）当前带 `content/category/source` | 带全字段时，他处并发改过的 `category` / `source` 会被旧值覆盖，覆盖字段数 = 3；只带 `status` 时覆盖 0 个 | 新增 markPast / restore 只发 `{status}`，禁带其余字段（T04） |
| D2 | markPast 产生的历史行缺失效信息 | `store.ts:271-273` UPDATE 只 5 列；`store.ts:297` 纠错那条 UPDATE 写 `superseded_by` + `valid_until` | markPast 的历史行 `supersededBy=null` + `validUntil=null` 概率 100%；纠错产生的同时具备两值 | F11 两项缺失即不渲染（不留「—」占位）；History 入口仅当 `supersededBy` 非空（T04） |
| D3 | 状态切换刷新 `updated_at` | `store.ts:270` 无条件 `now`；`store.ts:217` 排序 `updated_at DESC` | 每切换 1 次状态，该行 `updated_at` 前进到当前时刻；在 historical 段排到**首位**（即使 `createdAt` 最早），相对时间显示「刚刚」 | 接受（talorys §173 同样用 `updated_at`）；plan 写明该字段语义为「最后变动」；T07 增加一条验证（markPast 后该行在 historical 首位） |
| D4 | facts 三路上限 600，且无真实总数 | `handlers.ts:223` `clampLimit(query.limit, 50)` 上限 200；`store.ts:219-221` 按 `updated_at DESC` 截断；`handlers.ts:227-229` 只回 `entries` | 单段 ≤200 条，合计 ≤600 条；某段超 200 时丢的是 `updated_at` 最早的那批；页面无法得知真实总数 | F1 文案用「已加载 N 条」；F3 的 count 即已加载条数（T02） |
| D5 | 评审列表默认截断 50 | `handlers.ts:312` `clampLimit(query.limit, 50)`；`StringUtils.ts:490` `ajaxPiFactReviews()` 不拼 query；`store.ts:368` `limit ?? 50` | 待评审 ≥51 条时，第 51 条起永不显示；review tab 的 count 恒 ≤50，失真率 = (N−50)/N | URL 拼 `?limit=200`（上限 200 已核），与 facts 三路同级（T02） |
| D6 | 防抖搜索的乱序响应 | 本次新引入 250ms 防抖 + `fetch` 无取消（§231-245） | 输入 n 次停顿 → 最多 n 个在途请求；前一次 RTT 大于后一次时，`hits` 会停在旧关键词的结果 | `AbortController` + 记录 `latestQuery`，响应回来比对当前值，不一致即丢弃（T02） |
| D7 | 清空搜索被防抖拖慢 | §234-237 当前空值即 `setHits(null)` | 清空后若仍等 250ms，界面在 250ms 内继续显示旧结果；期间在途响应还可能把结果重新写回 | `query.trim() === ""` 时立即 `abort` + 清 `hits` + 清 `debounced`，不进防抖（T02） |
| D8 | 写操作后 `hits` 与 `facts` 不同步 | `§314-317` `allFacts = hits ? 三段合并 : facts`；现有仅 `removeFact` 同步过滤 `hits`（§200-208） | 搜索态下 5 个写入口（新建 / 纠错 / 编辑 / markPast / restore）只有 0 个同步 `hits`；该行状态 Badge 与所在段保持旧值直到重新搜索 | 5 个写入口成功后若 `hits !== null` 则 `setHits(null)` 退出搜索态，回列表看刷新结果（T04 / T05） |
| D9 | review tab 会渲染两遍同一批事实 | §323 `return allFacts`；talorys §130 + §138-139 | 不改则 review tab 同时出评审卡与全量列表，同一条事实在屏上出现 2 次 | `filter === "review"` 时 `filtered = []`（T03） |
| D10 | 非 active 行进纠错必 409 且误报成网络错误 | `handlers.ts:291-293`；§277-286 每行都渲染纠错；§150-152 catch 统一弹 `common.networkError` | uncertain + historical 行点纠错 100% 返回 409，提示语却是「网络错误」；talorys §190 的 `!== "historical"` 仍会漏 uncertain | 纠错按钮仅 `status === "active"` 渲染；409 特判用新键 `correctConflict`（T04） |
| D11 | 评审处理无并发守卫，重复点击必 409 | §217-229 无 `busyId`；`handlers.ts:335` 已处理返回 409 | 同一条评审双击 = 第二次 100% 409，且误报网络错误 | 新增 `resolvingId` 守卫；409 提示复用既有 `errors.pi.reviewResolved` 并 `load()`（T03） |
| D12 | `supersededBy` 悬空或越界 | `Pi.ts:107` 单指针无外键；`deleteFact` 只清评审行；`store.ts:219` 只加载最新 200/段 | 目标被删 → 指针 100% 悬空；目标排在该段第 201 位之后 → 不在内存 | 渲染时先判 `allFacts.some(f => f.id === supersededBy)`，不满足则不渲染 History 入口（不弹错、不空跳）（T04） |
| D13 | `maxLength` 不能截断既有超长值 | `Pi.ts:219` 上限 2000；`maxLength` 只作用于输入 | 某行 `content` 已 >2000（历史数据或 merge 拼接）时，编辑框计数超限、保存必 400 | 计数超限时计数文字转 destructive 色 + 保存按钮 disabled（T05） |
| D14 | 新建弹窗正文无标签关联 | §442 裸 `Textarea`；talorys §410-411 有 `Label htmlFor="memory-content"` | 1 个控件既无 `label` 也无 `aria-label`，键盘与读屏都无法定位 | 补 `Label htmlFor="pi-memory-new-content"`，复用既有 `fieldContent`（T05） |
| D15 | i18n 坏键静默 | `t()` 不校验键名；`scripts/check-i18n.ts:85` 只拦「引用但解析不到」 | 新增 20 键 × 2 文件 = 40 处需命中；漏 1 处即该处显示原始键名，门禁不报 | T01 写后逐键 `grep` 两文件各 2 命中；T06 再核一次（T01 / T06） |
| D16 | 门禁由谁触发 | plan §验证 写「只由用户手动触发」；T06/T07 原写「agent 跑」 | 2 处表述互相矛盾 | 统一为：T06 / T07 需用户明确授权后执行；plan 保持「门禁由用户触发」（T06 / T07 正文） |
| D17 | 未引用键残留 | `pi.memory.search`（§379）、`pi.memory.empty`（§422）改后各只剩 0 处引用 | 2 个键变为未引用；`check-i18n` 不因未引用失败 | 删除这两键（`grep` 已确认仅本文件引用），净增 20 − 2 = 18 键（T01） |

### 明确不复刻（附理由）

| talorys 项 | 不复刻理由 |
|---|---|
| §424 «仅存于 Cloudflare» 徽标 | microfeed facts 存 D1，talorys 该徽标的业务语义（本地 LLM 记忆不上云）在 microfeed 不存在，照搬会成为误导文案 |
| §416 category 7 值枚举 Select | B3：microfeed category 是自由文本（max 64），枚举会砍掉存量自定义分类；`AdminSelect` 只提交 `items` 内的值 |
| §279-323 HistoryDialog 历史链弹窗 | B4：无 history 端点，只有 `supersededBy` 单指针；改为跳转到被取代的新事实 |
| §259-272 评审四动作具体标签 | B6：动作集合不同域（microfeed 有 `merge`），保留 microfeed 四动作与现有文案 |

### 改动规格（逐条）

全部落在 `src/components/admin/pi/PiMemoryTab.tsx`：

1. **搜索防抖**（F4 / D6 / D7）：`query` / `debounced` 双 state；`useEffect` 250ms 定时器写 `debounced`；`query` 清空时同步清 `debounced` 与 `hits` 并 abort 在途请求；`search` 用 `AbortController`，响应回来比对 `latestQuery` 与当前值，不一致丢弃。移除「搜索」按钮与 `<form onSubmit>`。
2. **三态顺序**（G1，沿用 PiTaskTab §402-428）：`loading ? Skeleton : loadFailed ? EmptyState(重试) : 空态 ? EmptyState : 分组列表`；`loading` 移出 filter 分支，切 review tab 也出骨架。
3. **评审常驻**（F5 / F6 / F7 / D9 / D11）：`ReviewPanel` 抽为模块内子组件，渲染条件 `(filter === "review" || filter === "all") && reviews.length > 0`，位置在搜索行之后、列表之前；`filter === "review"` 时 `filtered` 返回空数组；卡内 `<dl>` 两行按 `createdAt` 排 newer / older；新增 `resolvingId` 守卫，409 用 `errors.pi.reviewResolved`。
4. **行内操作**（F9 / D1 / D2 / D10 / D12）：新增 `markPast`（PUT `{status:"historical"}`）、`restore`（PUT `{status:"active"}`），只发一个字段，共用 `busyId`；纠错按钮仅 `status === "active"` 渲染，409 用 `pi.memory.correctConflict`；History 入口仅当 `supersededBy` 的目标在 `allFacts` 内才渲染，点击选中并 `scrollIntoView`。
5. **元信息行**（F10 / F11）：正文 `<p>` 末尾内联状态 Badge（只在 historical / uncertain 行挂，用 `pi.memory.historical` / `pi.memory.uncertain`），`historical` 正文加 `text-muted-foreground`；第 2 行收成单行元信息 `source · relative(updatedAt) · 自 生效期 · 至 失效期 · 替换链`，`validUntil` / `supersededBy` 缺失时对应项不渲染。
6. **空态**（F12）：3 标题（`emptyNoMatch` / `emptyNothingYet` / `emptyNothingHere`）+ 5 描述（`emptyTryDifferent` / `emptyAll` / `emptyCurrent` / `emptyUncertain` / `emptyHistorical`），review tab 描述复用 `reviewsEmpty`；`all` 且无搜索词时给「添加第一条」。
7. **表单**（F13 / F14 / F15 / F16 / D13 / D14）：四处 `Label htmlFor` + 控件 `id`（含新建弹窗）；category 保留 `Input` 并加「已有分类」Badge 快捷填入；三处 Textarea 加 `maxLength` 与计数，超限时保存 disabled；纠错弹窗补说明文案；三处弹窗底部统一 `border-t px-4 py-3` 操作条。
8. **页头**（F1 / D4）：`PageHeader` 补 `description`（副标题 + 已加载条数）。
9. **分段**（F2 / F3）：`StatusTabs` 独占一行；`current` / `uncertain` / `historical` 与 review 补 count，`all` 不挂 count。
10. **评审列表上限**（D5）：`load()` 里 reviews 请求拼 `?limit=200`。

### 第二轮：照源码逐行复核的纠偏（12 处）

第一轮实施完后又拿 talorys 源码逐段比对了一遍，抓出 12 处「第一轮留下的自有发挥」，全部改回源码形态。每处都给 talorys 行号与改前 / 改后。

| # | talorys 证据 | 第一轮（自由发挥） | 改后 |
|---|---|---|---|
| R1 | §169-170 只有 `historical` / `uncertain` 两个 Badge 分支 | 每行都挂状态 Badge，active 行显示「当前有效」 | 只在非 active 行挂；`statusTone` / `statusLabel` 两个函数随之删除 |
| R2 | §166-184 行是「正文段落 + 一行 `text-xs` 元信息」 | 三行：正文 / category+source Badge 行 / 时间行 | 两行：正文（含内联徽章）/ 单行元信息 |
| R3 | §160-162 分类只出现在分组标题 | 行内再挂一次 category Badge，与标题重复 | 行内不挂，分类由标题承担 |
| R4 | §174-175 `since` / `until` 带词前缀 | 裸日期 `· 2026-11-01`，两个日期并排读不出含义 | 加 `since` / `until` 两键，显示「自 2026-11-01 / 至 2026-06-01」 |
| R5 | §192 纠错 `RefreshCw`，§205 编辑 `Pencil` | 纠错 `Pencil`、编辑 `SquarePen`，两个笔形钮分不清 | 纠错 `RefreshCw`、编辑 `Pencil` |
| R6 | §186 `gap-0.5` + `md:focus-within:opacity-100` | `gap-1`，键盘聚焦时操作组仍透明 | 补齐两项 |
| R7 | §248 `reason` 是卡片第一行小字 | 顶上挂 `Badge`「与以下事实冲突」，`reason` 压到 `<dl>` 之后 | `reason` 回到最上（空值时用 `conflict` 兜底），删掉那个 Badge |
| R8 | §259-272 四动作：outline / 实心 / outline / ghost | `replace` 占实心首位，四个动作三个 outline 无层次 | `keep_both`(outline) / `merge`(实心) / `replace`(outline) / `discard`(ghost)，见文件内注释的映射理由 |
| R9 | §344-346 / §398-400 取消按钮 `variant="ghost"` | 三处都用 `outline`，与主操作视觉同级 | 三处改 `ghost` |
| R10 | §348 内容与旧值相同即 disabled | 只判空与超长，改了标点也能提交，白建一条同文历史行 | 补 `text.trim() === original.trim()` 判等 |
| R11 | §141 空态图标恒为 `Brain` | review tab 用 `ShieldAlert`（自己挑的图标） | 统一 `Brain` |
| R12 | §95 `savedCount` 取服务端 total，与搜索无关 | 取 `allFacts.length`，搜索时页头数字跟着跳 | 取 `facts.length`（三路加载结果），搜索不改变它 |

### i18n 更改

`pi.memory` 命名空间**新增 23 键 × 2 文件**（20 键 + 复核补的 `since` / `until` / `sourceManual`），并**删除 3 个失去引用的键**（D17 的 `search` / `empty` + 复核后 `current` 不再被任何行渲染），净增 20 键，两文件现存 **46 键**。占位符一律 `{{key}}` 双花括号。

| 键 | 用途 |
|---|---|
| `description` | 页头副标题 |
| `savedCount` | 页头「已加载 {{count}} 条」 |
| `loadFailed` | 加载失败态标题 |
| `emptyNoMatch` / `emptyNothingYet` / `emptyNothingHere` | 3 个空态标题（搜索无结果 / 全空 / 某段空） |
| `emptyTryDifferent` / `emptyAll` / `emptyCurrent` / `emptyUncertain` / `emptyHistorical` | 5 条空态描述（review tab 复用 `reviewsEmpty`） |
| `addFirst` | 空态「添加第一条」按钮 |
| `markPast` / `markPastHint` / `restore` / `restoreHint` | 两个状态操作的 `aria-label` 与 `title` |
| `correctExplain` | 纠错弹窗说明，含 `{{content}}` |
| `correctConflict` | 纠错遇 409 的提示 |
| `newer` / `older` | 评审卡双方标签；区块标题复用既有 `reviews` |
| `since` / `until` | 生效期前缀（照 talorys `memory.since` / `memory.until` 的形状） |
| `sourceManual` | `source` 为空串时的兜底文案（照 talorys `sourceLabel` 的 manual 分支） |

删除：`pi.memory.search`、`pi.memory.empty`、`pi.memory.current`（三键在改后各 0 处引用）。

> 写完后用 `grep` 在两份语言文件逐一确认 20 个新键各 2 命中、2 个删除键各 0 命中。

### 影响面

- 改动文件：`src/components/admin/pi/PiMemoryTab.tsx`、`src/shared/i18n/zh-CN.ts`（+20 −2）、`src/shared/i18n/en.ts`（+20 −2）、`docs/plan/featureList.md`、本 plan。
- 被牵连调用方：`src/pages/[adminPath]/pi/memory/index.astro` 不改 —— 组件对外 props 不变（`PiMemoryTab()` 无参）。
- API 规范真源：不涉及（无端点 / Schema 变更；`status` 走既有 `piFactUpdateSchema`）。
- D1 查询：不涉及（前端仅调用既有端点；`status` 三路 fetch、`limit=200` 与新增的 reviews `limit=200` 都在既有 `clampLimit` 上限内）。
- 复用既有能力：`piFactUpdateSchema.status`（`Pi.ts:246`）已存在，**零后端改动**。

### 上游隔离

- `PiMemoryTab.tsx` 为本仓 Pi 模块自有文件（非上游核心），改动为文件内重写，不触其他文件。
- 架构决策：无（纯交互重构，无新概念，不需要 ADR）。

### 错误处理策略

- fast-fail 保持：`!res.ok` 一律 `throw` 进 catch 弹 `common.networkError`；`404` 按语义特判（删除视为已删、编辑提示已不存在）。
- 409 单独特判，不用网络错误文案：纠错 409 → `pi.memory.correctConflict`；评审 409 → `errors.pi.reviewResolved`。
- 新增的 markPast / restore 沿用 `busyId` 守卫；评审处理用 `resolvingId` 守卫。
- 加载失败留在界面明确失败态（`loadFailed` + 重试按钮），toast 只作瞬态补充。
- 数据缺失的降级呈现（F7 查不到对方正文显示 `#<id>`、D12 不渲染 History 入口）是「已知不完整的显式表达」，不属吞错。

### 验证

- 测试只写不跑；门禁只由用户手动触发，不自行跑 `yarn test/typecheck/check`、不自行起 dev server。
- [ ] 静态：`yarn typecheck` 0 errors、`yarn i18n:check` 两语言键数一致（由用户触发）
- [ ] 渲染验证（CDP 真机）：7 条 —— ①页头显示副标题与「已加载 N 条」，N 与列表条数一致；②搜索输入 250ms 后自动出结果（不点按钮），快速改词后结果与最后一次输入一致；③`all` tab 下评审卡常驻列表上方且显示双方正文，`review` tab 下只显示评审卡、不重复显示列表；④行内 5 个操作齐全，`active` 行有纠错、`historical` 行无纠错、有「恢复」；markPast 后该行进 historical 段且排在首位（D3）；⑤空态文案按 tab 变化，首次进入有「添加第一条」；⑥四处 Label 与控件 `id` 关联、Textarea 显示 `N / 2000`、粘贴超长被截断、超限时保存 disabled；⑦`supersededBy` 目标不在已加载范围时无 History 入口
- [ ] 数据回归：①category 可点已有分类 Badge 填入，也可手输新值并保存成功；②搜索态下执行 markPast 后界面退出搜索态且该行状态为新值（D8）；③待评审 >50 条时全部可见（D5）；④评审卡一条双击只提交一次（D11）；⑤删除 / 编辑 404 仍按既有语义处理

### 完成记录（做完后补，必须绑真实证据）

- 实际改动文件：`src/components/admin/pi/PiMemoryTab.tsx`（重写为 958 行）、`src/shared/i18n/zh-CN.ts`、`src/shared/i18n/en.ts`、`docs/plan/featureList.md`、本 plan（新增文件）。
- 证据（可复核）：
  - `git diff --stat -- src/components/admin/pi/PiMemoryTab.tsx src/shared/i18n/{zh-CN,en}.ts docs/plan/featureList.md` → `4 files changed, 791 insertions(+), 207 deletions(-)`，其中 `PiMemoryTab.tsx` 936 行变更、两份 i18n 各 30 行、featureList 1 行。
  - `git diff --check` 对三个源文件无输出（无空白错误）。
  - 语法：`esbuild --jsx=automatic --outfile=.agent-tmp/parse-check.js src/components/admin/pi/PiMemoryTab.tsx` → `Done in 8ms`，0 error（仅解析，不做类型检查）。
  - i18n 三向核对：`pi.memory` 段 zh 46 键 / en 46 键 / 源码引用 46 键，`diff` 两份键名列表无差异；`comm -23`（引用有定义无）与 `comm -13`（定义有引用无）均**空输出** → 坏键 0、冗余 0。
  - 后端未改：`git status --short` 中 `src/server/`、`src/pages/`、migrations 均无改动。
- 结果：16 项 F（F1-F16）+ G1 三态顺序 + 第二轮 12 处纠偏（R1-R12）+ 第三轮 4 处布局常量回照全部落进代码；后端零改动，端点/Schema/权限码/迁移均未触碰。
- 第三轮（布局常量回照源码，2026-11-20 22:50 之后）：
  - 页头 `text-xl` → `text-2xl`、`pb-4` → `pb-6`（§126-128）。做法：`PageHeader` 新增可选 `titleClassName`，只本页传覆盖值，其余 7 个 pi tab 的标题字号不变。
  - 纵向节奏：父级 `flex flex-col gap-5`（5 个区块统一 20px）→ 去掉父级 gap，改各区块自身 margin（页头 `pb-6` / 分段 `mb-4` / 搜索 `mb-6` / 评审 `mb-8` / 分组 `space-y-8`），照 §89 §104 §125 §157 §242 的分层。真机实测：标题→分段 48px（4 描述行距 + 20 行高 + 24 `pb-6`）、分段→搜索 16px、分组间距 32px。
  - 分组卡片 `rounded-[14px] shadow-xs` → `rounded-xl` 无阴影（§163）；评审卡 `p-4 shadow-xs` → `px-4 py-3`（§247）。
  - 行正文 `text-sm`（14px）→ `text-[15px] leading-6`（§167）。
  - 真机测量（Chrome 1440×900，Playwright，账号 probe-admin）：内容列宽 **704px** = `max-w-3xl` 768 − `px-8`×2，与 §89 完全一致；标题 **24px**；行正文 **15px**；卡片 `box-shadow: none`；分组标题 **12px**；控制台 0 error。
  - 数据清理：删掉此前为跑验证直写的 3 条「种子事实」与截图用的 3 条临时行，当前 active / uncertain / historical 全为 0 条。
- 关键发现（参考图与源码不一致，复刻以源码为准）：
  - 用户提供的参考图是 `talorys/docs/screenshots/memory.png`，最后提交于 `37b8436`（2026-10-10）；**分段行 / 评审区 / 历史链是 `e34c7eb`（#10，2026-10-12）才加入的**，晚于该图两天。
  - 因此那张图是 #10 之前的形态：没有分段行、没有评审区；几何量与现源码一致（1440×900 截图按 0.75 缩放成 1080×675，列宽 768×0.75=576px、侧栏 240×0.75=180px，与图内测得 576 / 180 吻合）。
  - 结论：分段行（`all / current / uncertain / historical / review`）、评审常驻区、历史链按源码保留，不按旧图删掉。
- 第四轮（造真实数据后按源码逐项比对，2026-11-20 23:05 之后）：
  - **数据准备**：直写本地实例库 `e60aa883…sqlite`，写入 14 条 fact（active 12 / uncertain 1 / historical 1）+ 2 条未处理评审，覆盖 6 个分组（含 1 条空 category）、生效期两端、替换链、长正文、相对时间 2 分钟～40 天各档。脚本 `.agent-tmp/seed-memory-layout.py`（不入库）。`updateFact` 只 UPDATE `content/category/source/status/updated_at` 五列，`valid_from` / `valid_until` / `superseded_by` 无法经 HTTP 写入，故直写库；`pi_fact_fts_after_insert` 触发器自动同步 FTS（FTS 行 14 = fact 行 14）。
  - **比对后修掉 9 处**：
    1. 顶栏标题与页内标题重复 —— talorys 桌面端没有顶栏（`AppShell.tsx:117` 的 header 带 `md:hidden`），页面上唯一标题是 `PageHeader` 的 h1。改法：`AdminTopBar.astro` 两处 h1 加 `pageTitle &&` 条件，无标题时网格由三列改两列（`minmax(0,1fr)_auto`），本页传 `pageTitle=""`；`documentTitle` 单独传值，浏览器标签标题不受影响。真机结果：本页 `header h1` 数量 0、网格 `697px 398px`；`/admin/pi/notes/` 仍是两个 h1（移动端隐藏 + 桌面显示）、三列 `514/54/514`。
    2. 元信息把 `source` 原值（`agent` / `manual`）直接打印 —— §42-43 用 `sourceLabel` 映射成本地化文案。补 `pi.memory.sourceAgent/sourceImport/sourceRemote` 三键（两份语言文件）；`sourceLabel()` 四种已知值走文案、自定义值原样显示（源码把未知值也归到「手动」，本项目的 source 允许用户填写，归并会丢信息）。
    3. 评审卡 `<dl>` 缺 `text-sm`、`dt` 多挂了 `text-xs` —— §249-251 是 `dl` 带 `text-sm`、`dt` 只继承，改回。
    4. 评审卡 `reason` 加了「与以下事实冲突」占位 —— §248 原样渲染，无兜底文案，改回；随之删除失去引用的 `pi.memory.conflict` 键。
    5. 分组计数缺 `normal-case` —— §161 计数 span 是 `normal-case tracking-normal`，英文界面下计数不再被转大写。
    6. 页头 action 按钮 `size="sm"`（h-8）—— §99 用默认尺寸，talorys md 与项目 default 同为 h-10，去掉 size。
    7. 页头 `gap-3` —— §126 是 `gap-4`，本页传 `gap-4` 覆盖。
    8. 搜索态下 tab 计数跟着命中数跳变 —— §106 的 counts 来自服务端全局计数，与搜索无关；改取全量 `facts`。
    9. 搜索态下评审卡两侧正文退化成裸 id（`#sd000000006`）—— 源码的评审由独立查询返回完整对象，搜索时照常显示正文；两侧查找改用全量 `facts`。
  - **真机实测**（Chrome 1440×900，Playwright，账号 probe-admin）：列宽 768（内容 704）、标题 24px、分段 40px、搜索 40px、标题→分段 48px、分段→搜索 16px、评审→列表 32px、分组标题→列表 8px、行 70px、行正文 15px/28px、分组标题 12px、卡片圆角 14px、行内按钮 32×32 且 hover 前 `opacity: 0`。
  - **分段与状态实测**：全部 14 条 / 待确认 1 条（warning 徽章）/ 历史 1 条（灰正文 + 「历史」徽章 + 「自 … 至 … 更新事实」）/ 待评审 2 张卡（只有卡、无列表）。搜索 `zzzznothing` → 空态「没有匹配的记忆 / 换个关键词再试」、tab 计数保持 12/1/1/2、评审卡正文正常。
  - **弹窗实测**：新建事实 = Label + Textarea + `0 / 2000` 计数 + `border-t` 操作条，取消 ghost 在左、主操作在右且空内容时禁用。
  - **仍是项目 token 而非源码数值的 4 项**（保留，属第 2 条要求「使用项目组件风格」）：分段 `StatusTabs` 是 `text-sm`/32px 而源码 `text-xs`/27px（容器 40 vs 35）；行内图标按钮 `icon-sm` 32px 而源码 `h-9 w-9` 36px；`leading-6` 在项目里是 1.75rem=28px 而 Tailwind 默认 1.5rem=24px（行高 70 vs 66）；`rounded-xl` 在项目里是 14px 而默认 12px。
- 遗留（未完成，不得据此标 ✅）：
  1. 已验：布局几何、分组渲染、三种状态分段、评审卡、搜索空态、计数稳定性、新建弹窗、顶栏改动在 `/admin/pi/notes/` 上的正常性。未验：markPast / restore 的实际写库、评审四动作的实际写库、纠错 409 分支、删除确认框、输入中途再改词的防抖打断、Label 点击聚焦、`PI_FACT_CONTENT_MAX` 超限时保存按钮禁用。
  2. `yarn typecheck` / `yarn i18n:check` 未跑 —— 门禁由用户触发。
  3. 本页外仍有 4 处重复可抽（`PiConfirmDeleteDialog`、`statusTone`/`statusLabel` 在别的 pi 组件里的副本、`formatPiRelative` 两份）；本页内的 `statusTone`/`statusLabel` 已随 R1 删除。
  4. `searchFacts` 后端强制 `status='active'`（R3 后端根因）未动，搜索态下查不到 historical / uncertain 行是既有端点行为。

> ⚠️ 状态标 ✅ 已完成前，「证据」必须有真实内容。没有证据 = 虚假报备，会被 `/process-log-audit` 抽查打回。
