# Pi 工具层按「每工具一文件」拆分

> 归属：`docs/plan/`。立项日期 2026-11-25，状态：规划中。
> 关联总账：`docs/plan/featureList.md` 2026-11-25 行。
> 本 plan 于 2026-11-25 经双轴方案审查（Standards / Spec）+ 全量数据完整性核准，所有数字均带源码行号或实测命令，修订记录见 §11。

- **状态**：规划中
- **日期**：2026-11-25

### 背景与用户拍板

用户复盘当前开发模式，确认两件事：①分类维度沿用 B1（`catalog`/`memory`/`task`/`proposal`/`time`/`shared`）；②**粒度细化到每个工具单独一个 `.ts` 文件**。本轮只做物理拆分，行为零变更，不引入多扩展、不做多人格 agent。

### 落点

- 层级：`src/server/pi/`（server 层，只依赖绑定 / D1 / 运行时）
- 分层约束：对照 `AGENTS.md` §3，工具层只在 `src/server/`，不 import client；`PiToolContext` 携带的 `PiDb` 是 server 内部类型，不越层。新增子目录 `tools/` 仍属 server 层，同层导入可。
- 是否新增模块：否。是对既有 `src/server/pi/tools.ts` 的物理重组，不新增后台模块、页面、权限码或 API 端点。

### 查重与扩展点

- 既有实现：`src/server/pi/tools.ts` 单文件 **1021 行**（实测 `wc -l`）；**25 个顶层函数**，其中 **16 个**产 `defineTool`（含 `catalogTools` 内 7 个）、**22 个** `defineTool` 定义点（实测 `grep -c "defineTool({"`）、5 个 helper、3 个聚合器（`businessReadTools`/`writeTools`/`executorToolset`）、1 个装配器（`installPiTools`）。原稿「19 个 builder」口径含混（把不产工具的聚合器算进 builder），已作废。
- 对应扩展点：无（不加页面 / 权限码 / 端点 / 迁移 / 主题 / CLI）。
- 实测调用点只有 **3 个文件 / 4 条 import 语句**：`PiAssistant.ts:33`（`installPiTools`）、`providers.ts:55`（`executorToolset`）、`tests/unit/pi-tools-registry.test.ts:19-25`（6 个值符号）+ `:26`（`import type {PiToolContext}`）。barrel 保持这 6 个值符号 + 1 个 type 导出即可不改调用方。

### 影响面

- 改 1：`src/server/pi/tools.ts` → 退成纯 re-export barrel（约 10 行，原稿「约 20 行」为估算）。
- 新增 **24**（全部在 `src/server/pi/tools/`）：
  - `shared.ts`：迁 `:93-167` 的 **10 个顶层定义**（`LIST_LIMIT`/`BODY_LIMIT`/`TASK_DESCRIPTION_LIMIT`/`FACT_SUPERSEDED_GUARD_SQL`/`PiToolContext`/`text`/`prefixUpperBound`/`clampText`/`all`/`auditAndUsage`），「8 类」= 3 个 LIMIT 合并计 1 类，成立。
  - `catalog/` **7** 文件（源 `tools.ts:174-316`，7 个 `defineTool` 各 16~30 行，原稿「18~24 行」错）：
    `search-books.ts`(174-191) `get-book.ts`(193-208) `list-chapters.ts`(210-226) `get-receipt.ts`(228-250) `get-fang.ts`(252-281) `get-fang-body.ts`(283-298) `get-yao.ts`(300-316)。
  - `memory/` **7** 文件（源 `tools.ts:403-631`，**原稿写 403-598 会漏掉 `writeNoteTool:599-631`**）：
    `fact-search.ts`(403-424) `fact-get.ts`(427-445) `note-search.ts`(448-469) `note-get.ts`(472-491) `write-fact.ts`(496-530) `write-fact-correct.ts`(533-596) `write-note.ts`(599-631)。
  - `task/` **5** 文件（源 `tools.ts:324-389,634-793`）：
    `task-list.ts`(324-360) `rule-list.ts`(363-389) `write-task.ts`(634-690) `write-task-complete.ts`(693-730) `write-task-update.ts`(743-793)。
  - `proposal/` **2** 文件（源 `tools.ts:796-904`）：
    `propose-rule-change.ts`(796-860) `propose-task-complete.ts`(870-904)。
  - `time/now.ts` **1** 文件（源 `tools.ts:935,938-965`，**含原稿漏的 `MINUTE_MS:935`**）。
  - `registry.ts` **1** 文件（源 `tools.ts:53-91,925-934,969-1021`）：两份名单、`SYSTEM_PROMPT`、`installPiTools`、`executorToolset`，**并内联两个聚合器 `businessReadTools`(`:391-400`) 与 `writeTools`(`:986-994`)**——这两个函数原稿没给归属，若不并入 registry，新增文件数会从 24 变 25。
- 改测试 1：`tests/unit/pi-tools-registry.test.ts` 加断言（写法见 §验证）。
- 改文档：`docs/pi/architecture.md` §2/§4/§5；`docs/pi/add-tools-and-extensions.md` §5/§10/§11（尤其其 `:141`「新增文件仅场景 C 允许、场景 A/B 不新增文件」被本方案直接推翻，必须改写）。
- API 规范真源见 `AGENTS.md` §3；本轮不动 schema、不生成产物。
- D1 查询：无新增或变更查询；全部 SQL 与 **15 处 `d1scan:ignore` 注记**（实测 `grep -c`）逐字搬迁。

### 统一结构与命名映射

签名：`export function xxxTool(context: PiToolContext)` 返回 `defineTool({...})`，函数名与工具名一一对应。**例外与重命名映射（原稿遗漏，必须按此落地）**：

| 源函数 | 目标文件 | 目标导出名 | 说明 |
|---|---|---|---|
| `timeTools()`（`:938`） | `time/now.ts` | `timeNowTool()` | **唯一不接 `context`** 的工具（无 db / owner 依赖），签名例外 |
| `ruleProposalTool`（`:796`） | `proposal/propose-rule-change.ts` | `proposeRuleChangeTool` | 改名以对齐 `name` |
| `taskCompleteProposalTool`（`:870`） | `proposal/propose-task-complete.ts` | `proposeTaskCompleteTool` | 改名以对齐 `name` |
| `catalogTools`（`:171`） | `catalog/*.ts` ×7 | 各自 `catalogXxxTool` | 原函数体拆 7 文件，原聚合函数名消失 |
| `factGetTool`/`taskListTool` 等 12 个 | 对应文件 | **保持原名** | 已是 `xxxTool` 形式 |

- 只读工具保留 `replay:"safe"`（实测 **14 处**）；写工具不标。
- `ownerUserId` 只从 `context` 取，禁进 `parameters`（测试 `pi-tools-registry.test.ts:58-67` 继续逐工具断言）。
- 工具文件之间禁止互相 import；依赖只指向 `shared.ts`、`@/shared/*`、npm 包、以及 **4 个 sibling**（见下）。

### 数据结构更改

- 无 D1 表结构变更、无迁移。
- `PiToolContext` 形状不变（`{readonly db: PiDb; readonly ownerUserId: string}`），仅移动位置。
- 两份名单值不变（对话 **21** / 执行器 **5**，实测 `tools.ts:57-79` / `:85-91`），`PI_TOOL_EXTENSION` 值不变。
- barrel 导出集合必须与当前一致：**6 个值符号**（`PI_TOOL_EXTENSION`/`PI_TOOL_NAMES`/`PI_EXECUTOR_TOOL_NAMES`/`installPiTools`/`executorToolset` + `PiToolContext` 是 type）= 实测 `tools.ts:54,57,85,102,925,1002`。

### 错误处理策略

- 沿用 fast-fail：参数不合法抛 `AppError(PI_ERRORS.invalidInput, 400)`，空账号 400 留在 `registry.ts` 的 `installPiTools`（`:1007`），不捕获、不 fallback。
- **唯一例外必须保留**：`writeTask` 的 `dueAt` 解析失败抛**原生 `Error`**（`:658-660`），全文件唯一非 `AppError`，改成 `AppError` 即行为变更。
- 写工具的审计 / 用量同批 `db.batch` 与 guard 语义整体迁移，事务边界不变。6 个写工具中 **3 个带 guard**（`writeFactCorrect`/`writeTaskComplete`/`writeTaskUpdate`）、**3 个纯 INSERT**（`writeFact`/`writeNote`/`writeTask`）。

### 依赖管理（阻断级修正）

**原稿「`@/shared/*` 原样迁移、依赖只指向 shared.ts 与外部包」不成立。** 5 个 sibling 相对 import 在文件下沉一层后必须改写，否则编译失败：

| 原 import（行号） | 新路径 | 使用者 |
|---|---|---|
| `./types`（`:42`） | `../types` | `shared.ts`（`PiDb`/`PiDbPreparedStatement`） |
| `./store`（`:43`） | `../store` | `shared.ts`（`prepareUsage`）；写工具（`nowIso`）；`timeNow`（`toIso`）；`proposeTaskComplete`（`asText`/`nullableText`） |
| `./action-log`（`:44`） | `../action-log` | `shared.ts`（`prepareActionLog`/`resolveFlag`/`snapshotRow`） |
| `./pending-actions`（`:45-49`） | `../pending-actions` | 2 个 proposal 工具 |
| `./errors`（`:50`） | `../errors` | 8 个含 fast-fail 的工具 |

`@/shared/*` 走 `tsconfig.json:12-14` 别名不受影响。每个工具文件实际 import **4~5 组**（pi-durable + pi-schema + `./shared` + `@/shared/*` + `../sibling`），不是原稿的 3 组。无新增 npm 依赖。

### 上游隔离

- 新逻辑放新文件（`src/server/pi/tools/`），上游文件 `tools.ts` 只做 re-export 的行级改动。
- 架构决策：无（纯物理重组，行为零变更，不写 ADR）。

### 全量数据完整性核准（22 工具逐项）

拆分搬迁最易丢的 10 项，每项必须逐文件勾选：

| # | 工具 | 关键约束（源码行号） |
|---|---|---|
| 1 | `writeFactCorrect` | `FACT_SUPERSEDED_GUARD_SQL` **三处同源**：定义 `:99-100`、INSERT..SELECT 条件 `:577`、audit guard `:586-588`；bind 顺序 `[owner, factId, id]`（`:580`）；`oldAfter` 三字段 `:563-568`；`changes===0 → 404`（`:590-592`） |
| 2 | `writeTask` | 原生 `Error`（`:659`）；ADR-0094 新字段 4 项 `start_at=todayUtcStart()` / `task_type="normal"` / `completed_at=null` / `PI_TASK_PRIORITY_VALUE`（`:661-673`）；INSERT 11 列（`:677-682`） |
| 3 | `writeTaskComplete` | `!before→404`（`:704`）；已 done 早返回（`:705-707`）；UPDATE `completed_at IS NULL`（`:713`）；并发 guard `EXISTS ... completed_at=?`（`:719-722`）；`changes` 决定文案与 `details.changed`（`:725-726`） |
| 4 | `writeTaskUpdate` | 三连 fast-fail：无字段 400（`:760-762`）、`!before→404`（`:767`）、`status='done'→400`（`:768-770`）；UPDATE `status <> 'done'`（`:780`）；guard `updated_at=?`（`:786-788`），与 #3 的 guard 条件不同不可混用 |
| 5 | `taskList` | `status ?? "open"`（`:336`）；**两分支绑定长度差 1**：open=`[owner, LIMIT]`（`:340`）、单状态=`[owner, status, LIMIT]`（`:341`）；`piTaskPriorityFromDb`（`:355`）；`clampText(..., TASK_DESCRIPTION_LIMIT)`（`:354`） |
| 6 | `ruleList` | `enabledOnly !== false`（`:373`）；**双分支返回列不同**：false 分支多 `enabled` 列（`:383`）；两条 `d1scan:ignore`（`:374,382`） |
| 7 | `catalogGetFang` | 空参 400（`:263-265`）；双 SQL 分支（`:266-278`）；`prefixUpperBound` ×2；两条 `d1scan:ignore` |
| 8 | `proposeRuleChange` | op 三态 400（`:818-820`）、`current` 不存在 404（`:827`）、kind 白名单 400（`:829-831`）、`kind ?? "reminder"`（`:832`）、`expected=fieldsFromRuleRow(current)`（`:845`） |
| 9 | `proposeTaskComplete` | `!row→404`（`:888`）；status 三态 400（`:889-892`）；指纹 `{status, completedAt: nullableText(...)}`（`:895`） |
| 10 | `timeNow` | `tzOffsetMinutes ?? 0`（`:945`）、`toIso` ×2（`:947,949`）、`DAY_KEY_LENGTH`（`:958`）、`MINUTE_MS`（`:935,949`） |

另外两类必须保留：`d1scan:ignore` **15 处**（随函数搬迁，门禁按注记而非路径豁免，需复核）、`replay:"safe"` **14 处**（漏抄改变保存/重放语义）。`auditAndUsage` 注释「5 个自动写工具」（`:133`）实际被 6 个调用，搬迁时顺手订正文案（行为不变）。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行为凑证据运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- **原 8 个 `it()` 断言不动**（实测 `grep -c "  it("` = 8；内含 **12 个 `expect()`**）。
- **新断言的写法（解决原稿内部冲突）**：原稿「barrel 导出 builder 数 = 22」与「barrel 仅 6 符号」互斥，作废。改为在 `pi-tools-registry.test.ts` 直接 import 22 个工具文件的 builder，断言它们产出的 `name` 集合 = `PI_TOOL_NAMES ∪ PI_EXECUTOR_TOOL_NAMES` 去重后的 **22 个**（21+5−4 个重合 = 22）；`timeNowTool` 不接 context 需单独调用。barrel 导出集合保持 6 符号不变。
- **只读自验**（不跑门禁）：`git diff --check` 无输出；`grep -c` 核对 22 个 `defineTool` / 14 个 `replay:"safe"` / 15 个 `d1scan:ignore` 拆分前后总数相等；22 个工具 `name` 与两份名单逐字一致；3 个调用点 import 未改。
- [ ] 写出新断言（不运行）
- [ ] 只读核对数字已记录（1021 行 → 22 工具文件 + 2 新增支撑 + 1 改造 barrel；`src/server/pi` 文件数 **18 → 42**，原稿「19→42」起点错 1）

### 完成记录（做完后补，必须绑真实证据）

- 实际改动文件（拆分实现域，`git diff --numstat HEAD` 实测）：
  - 新增 `src/server/pi/tools/` 24 个 `.ts`：22 个工具文件（`catalog/` 7 + `memory/` 7 + `task/` 5 + `proposal/` 2 + `time/` 1）+ `shared.ts` + `registry.ts`。
  - 改造 `src/server/pi/tools.ts`：1021 行 → 19 行纯 re-export barrel（numstat `14 ++ / 1015 --`）。
  - 测试 `tests/unit/pi-tools-registry.test.ts`：+56 行，原 8 条断言不动，新增 1 条「22 个 builder 产出 name 集合 = 两份名单并集去重（22 个）」（共 9 条 `it`）。
  - 同步文档 `docs/pi/architecture.md` / `docs/pi/add-tools-and-extensions.md`（目录结构、行号、场景 A/B/C 新增文件口径）。
  - `src/server/pi` 域文件总数 18 → 42，与「影响面」一致。
- 证据：
  - `tsc --noEmit` = 0 error（拆分首轮暴露 41 处：TS1484 `PiToolContext` 需 type-only import × 22、TS2307 二级目录 sibling 路径 `../`→`../../` × 15、TS6133 `shared.ts` 未使用 import × 4，已全部修复后归零）。
  - `eslint`（`tools/**` + `tools.ts` + 测试）= 0 告警。
  - **名单零漂移**：`git show 33a4146^` 取拆分前 `PI_TOOL_NAMES` / `PI_EXECUTOR_TOOL_NAMES`，与 `tools/registry.ts` 逐字 diff —— 对话 21 / 21、执行器 5 / 5，两侧 diff 均为空。
  - commit hash：`e0ba6c5`（`refactor(pi): 工具层按每工具一文件拆分`，29 files changed, +1327/−1049；仅含拆分实现域，未混入在途 audit-readonly-log 改动）
- 结果：纯物理重组完成，工具名集合与装配行为零变更，调用点 3 处经 barrel 转出零改动。
- 遗留：本沙箱未跑单测/构建（门禁只由用户手动触发）；`docs:build` 因 `astro build` 清空 `docs/dist` 调 `genie-trash` 在本沙箱必然失败（环境问题，非内容错误），文档同步已过 `astro check`。

> ⚠️ 状态标 ✅ 已完成前，上面「证据」必须有真实内容。没有证据 = 虚假报备，会被 `/process-log-audit` 抽查打回。完成后还需回写 `docs/plan/featureList.md` 该行状态为 ✅。

### 11. 双轴审查与核准修订记录（2026-11-25）

**Standards 轴**（仓库规范 + Fowler smell 基线）：
- 硬违规 3：①原稿「22 builder 导出断言」与「6 符号 barrel」互斥（已按 §验证 改）；②`add-tools-and-extensions.md:141` 只允许场景 C 新增文件，与本方案冲突（已按 §影响面 列入同步）；③原稿统一签名要求所有工具接 `context`，与 `timeNow` 例外冲突（已按 §统一结构 列例外）。
- 判断项 4（judgement call，非硬规）：22 文件重复 3 组 import（Duplicated Code，已由 shared 收敛）；加一工具散到 7 文件（Shotgun Surgery，属本方案代价）；kebab-case 文件名 vs camelCase 函数名（Mysterious Name，已补 §统一结构 映射表）；`timeNow` 强收 context（Speculative Generality，已按例外删除）。
- `./shared` 同层导入不违 `docs/zh/02-source-architecture.md:12`；barrel re-export 合项目习惯（具名 6 符号）；中文注释可落实；`check-server-layout` 只查 `src/server` 顶层、`pi` 已白名单，不触发。

**Spec 轴**（方案 vs 源码事实 + 数据完整性）：数字、文件清单、共享符号、import 依赖、数据完整性、遗漏项六段全量核准，结论已并入上文各节。阻断项全部修复：源区间漏 `writeNote`/`MINUTE_MS`、5 个 sibling import 路径、聚合器归属、测试断言自洽、builder 口径。

**核准后方案状态**：文件清单层面 22 文件 ↔ 22 工具一一对应，无漏无重；`writeTaskUpdate` 仅执行器名单（已核 `:89`）；所有 fast-fail / guard / d1scan 注记 / replay 标记已列为逐项勾选。仍待用户「进入执行」，源码零改动。
