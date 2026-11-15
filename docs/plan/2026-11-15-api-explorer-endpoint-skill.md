## 功能：新增 `api-explorer-endpoint` 项目级登记技能

- **状态**：进行中（🔨；第 5 次双轴复审后由 ✅ 回退，回写条件见「状态变更说明」）
- **日期**：2026-11-15

### 落点

- 层级：`.workbuddy/skills/api-explorer-endpoint/`（工具链项目级技能，文档资产）；`src/` 源码零改动。
- 分层约束：技能只描述「往 `src/shared/ApiExplorerCatalog.ts` 加 1 条目录数据」的流程，本身不进 `src/server/` / `src/client/` / `src/shared/`；技能内容重申 catalog 位于中立层、client 层组装 `AdminTreeGroup[]` 的铁律。
- 是否新增模块：是。按 `docs/zh/09-new-module.md` §0 查重，仓库两套技能目录并存：`.agents/skills/` 实存 **7** 个 `SKILL.md`（`AGENTS.md:11` 指向该目录）、`.workbuddy/skills/` 本轮前 **4** 个（本轮后 5 个），合计 **11** 个既有技能，无一覆盖「接口登记到 API Explorer」。本技能放工具链约定的项目级目录 `.workbuddy/skills/`，触发词路由已登记进 `docs/agents/core-rules.md` §触发词路由。

### 查重与扩展点

- 既有实现：`.workbuddy/skills/app-feature-delivery/SKILL.md` 只覆盖「公告 / 通知 / 运营位」类后端主动下发功能的端到端流程，其 `description` 触发词不含「新增接口」。本技能只取「目录 SSOT 登记 + 路由表 / 权限分发表登记 + 测试硬编码同步」这一段，handler 实现、权限码三镜像、D1 迁移与真机联调均不在本技能范围，也不转包给该技能。
- 对应扩展点：加 API 端点（把登记步骤固化）。新增端点不需要 `AdminPageGuards.ts` 登记；这两组端点不进 `OPENAPI_DOCUMENT`，OpenAPI 生成产物零改动。
- 触发词 **5 组**（用户 2026-11-15 追加 2 组）：「把 X 接口加到 API Explorer」「把 X 接口加到 API 浏览器」「新增 App 接口」「API 目录加端点」「新增接口怎么添加到 API Explorer」，全部逐字写进 `description`。

### 影响面

- 新建 4 个技能文件：`SKILL.md`、`references/endpoint-contract.md`、`references/source-of-truth.md`、`assets/endpoint-entry.template.md`。
- 新建本 plan；`docs/plan/featureList.md` 加 1 行；`docs/agents/core-rules.md` §触发词路由加 1 行（第 5 次复审 (a)5 的补登记）。
- 第 5 次复审修复另改：4 个技能文件内容、本 plan、`featureList.md` 状态列；以上文件均属文档资产。
- `src/` 零改动：目录数据、页面组件、Astro 入口、双语 i18n、测试、门禁脚本均未修改。
- API 规范真源是 `src/shared/OpenApiDocument.ts` 与 `ApiSchemas.ts`；本轮无 D1 查询、无迁移、无权限码改动。

### 上游隔离

- 全部为新增文件；上游文件只插行级改动（`featureList.md` 1 行、`core-rules.md` 1 行）。
- 架构决策：无。本轮不改架构，不新增 ADR。

### 方案量化（2026-11-15 只读调研实测）

- 目录现状 **29** 端点 = `/api/AppBookRequest/*` **25** + `/api/app/*` **4**；5 个 `categoryId`；双语 `explorerDetail` 各 **45** 叶子键、组件 **45** 处字面量 `t()`。
- 测试 `tests/unit/components/api-explorer-catalog.test.ts` **29** 个 `it()`；端点总数断言从 `APP_BOOK_REQUEST_ROUTES.length + APP_ENDPOINT_ROUTES.length` 派生，新增端点不需改。
- 需按特征同步的硬编码 **7 处清单 + 4 处标题数字**，详表在 `references/endpoint-contract.md`「测试硬编码详表」；上一轮方案只列了 3 处标题数字，本轮按实测补 `:513`「29 段待复制文本」。
- 第 5 次复审新增落点：`src/server/api/api-permissions.ts:45` `DOMAIN_RULES` 对内容端点（`login-credential`）必改，漏登记时 `requiredApiPermission()` 返回 `null` 并按拒绝处理（`:163-181`）；`tests/unit/api-permissions.test.ts` 的 `CONTENT` / `ANONYMOUS` 两张清单、逐端点权限码断言、fail-closed 循环按端点类型同步，落点在 `references/source-of-truth.md`「测试同步」。
- 典型场景（新增匿名 POST、参数复用现有 helper）：必改 **4 个文件**（handler、`access.ts` 2 处登记、catalog 1 条、`featureList.md` 1 行），`api-explorer-catalog.test.ts` **0 处**；`api-permissions.test.ts` 的 `ANONYMOUS` 清单按覆盖度加 1 项（第 5 个文件，漏加不阻断测试）。
- 零改动项：`ApiExplorerApp.tsx`、`index.astro`、双语 i18n、curl / 派生请求头、OpenAPI 生成产物。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行为凑证据运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- 本功能为文档资产，不新增测试；技能内自带「必同步的测试硬编码」指针、「测试同步」落点与「收尾自检」清单。
- `git diff --check` 与只读探针**只作自验，不作完成证据**；探针数字写进本节，跑完删除。
- [x] 只读探针数字已记录
- [x] `git diff --check` exit 0

### 实施记录（对应 `feature-template.md`「完成记录」段）

> 本段给改动证据。因门禁未跑、技能未在真实「新增接口」任务中实战验证，`featureList.md` 状态为 🔨 进行中；回写 ✅ 的条件见「状态变更说明」。

- **实际改动文件**：新建 4 个技能文件 + 本 plan；`docs/plan/featureList.md` 1 行、`docs/agents/core-rules.md` 1 行；`src/` 零改动。与「影响面」一致。
- **证据 1（git 原生输出，覆盖本轮未跟踪新文件）**
  - `git status --short` 摘录：
    ```
    ?? .workbuddy/skills/api-explorer-endpoint/
    ?? docs/plan/2026-11-15-api-explorer-endpoint-skill.md
    ```
  - `git diff --no-index --stat /dev/null <file>` 逐文件输出（2026-11-15 实测，均为 `1 file changed`）：`SKILL.md` **115 insertions(+)**、`references/endpoint-contract.md` **173 insertions(+)**、`references/source-of-truth.md` **78 insertions(+)**、`assets/endpoint-entry.template.md` **88 insertions(+)**，合计 **454 行**。
  - `wc -c` 字节数（同次实测）：`SKILL.md` **10793**、`endpoint-contract.md` **10443**、`source-of-truth.md` **7236**、`endpoint-entry.template.md` **4244**，合计 **32716 B**。
- **证据 2（逐文件改动摘要，`feature-template.md:43` 第一类）**
  - `SKILL.md`：决策树、路线 A 8 步 / 路线 B 7 步、条目形态选择、测试指针、零改动清单、收尾自检、项目红线；frontmatter 3 字段、5 组触发词。
  - `references/endpoint-contract.md`：13 字段契约、4 个 helper 完整签名与固定值、7+4 测试硬编码详表、派生函数、3 段真实条目摘录。
  - `references/source-of-truth.md`：22 个真源路径、测试同步落点表、权限码三镜像、i18n 与分层核对。
  - `assets/endpoint-entry.template.md`：5 个模板片段 + 填入后逐项核对表。
  - 本 plan、`featureList.md` 1 行、`core-rules.md` 1 行：进程日志与触发词路由登记。
- **非证据（仅自验）**：`git diff --check` exit 0（3 条 LF→CRLF warning）；只读探针 `.agent-tmp/api-explorer-review5-probe.mjs` **68 项**，第 1 轮在 I2 处中断（`git diff --no-index` 退出码 1 未捕获），前 47 项中 F2（`<placeholder>` 含头部说明共 4 处）、F5（assets 残留 `:384` 等 3 处行号）2 项 FAIL；删 assets 3 处行号引用、修 2 处探针判据后第 2 轮 **68 PASS / 0 FAIL**。探针跑完删除。两者不覆盖运行时行为，按 `feature-template.md:42-45` 不列为完成证据。
- **结果（三档制）**：**有条件可以** —— 4 个技能文件已写入、5 组触发词与 `core-rules.md` 路由表登记齐备、`src/` 源码零改动；门禁未跑、技能未在真实新增接口任务中实战验证，运行时可用性**未验证**。
- **遗留**：门禁未跑（待用户手动触发 `.microfeed-gate-subset`）；技能未在真实「新增接口」任务中实战验证；未 commit / push / 建分支；7 个 admin 组件的同类复制写法未改（范围外）。

### 状态变更说明

- 方案于 2026-11-15 上一轮交用户过目，用户回「进入执行」确认范围「只做登记技能」，并追加 2 组触发词；本轮按该授权一次性实施完毕。
- 多出的 2 个文件（本 plan + `featureList.md` 1 行）来自进程日志红线 `AGENTS.md:46`，已列在「影响面」；`core-rules.md` 1 行来自第 5 次复审 (a)5 的触发词路由补登记。
- **回退理由（第 5 次复审 H1 / H2）**：原 `featureList.md` 该行一新增即 ✅，未经过 📋 / 🔨 中间态；原完成记录的 `5 files / 115+ / 8-` 数字失真（复审当时实测 **116+**，本轮补 `core-rules.md` 1 行后 **117+**），`git diff --check` 不检查未跟踪文件，自跑探针已声明不作证据；「遗留」又自认技能未实战验证，状态声称超出证据范围。本轮把状态回退为 🔨 进行中，证据换成覆盖本轮交付物的 git 原生输出。
- **回写 ✅ 的条件**：用户手动触发 `.microfeed-gate-subset` 门禁通过，且在真实「新增 App 接口」任务中按技能走完一遍并核对落点无遗漏；两条满足后改 `featureList.md` 状态并在本段补证据。

### 第 5 次双轴复审修复记录（2026-11-15，用户「进入执行」）

基线 `HEAD = 560519c`，0 commit，`git diff HEAD --stat` = **5 files / 116+ / 8-**。Standards **3 硬违规 + 4 判断项 + 1 抑制**，Spec **12 项（a5 / b2 / c5）**，逐条处理如下：

| # | finding | 处理 | 落点 |
|---|---|---|---|
| 1 | S-H1 反虚假报备（证据不覆盖交付物、`115+` 失真） | 更正为复审当时 **116+**、本轮补 `core-rules.md` 1 行后 **117+**（`git diff --stat` 6 files / 117+ / 8-）；证据换 `git status --short` + 4 条 `git diff --no-index --stat` + `wc -c`；`git diff --check` 与探针移到「验证」节并声明不作证据 | plan「实施记录」/「验证」 |
| 2 | S-H2 进程日志跳步 | `featureList.md` ✅ → **🔨 进行中**；本段写明回退理由与回写条件 | `featureList.md`、plan |
| 3 | S-H3 重复承载（skill-creator:70） | helper 固定值、7+4 详表、派生函数、真源路径、45 键各只留一处；`SKILL.md` 只保留流程与指针 | `SKILL.md` + 2 references |
| 4 | S-判断项 Duplicated Code | 随 #3 消除 | 同上 |
| 5 | S-判断项 行号漂移限定仅 2/4 | 4/4 覆盖：`endpoint-contract.md` / `assets` 头部各补 1 句，`SKILL.md` 在「必同步的测试硬编码」节补 1 句，`source-of-truth.md` 原有；`SKILL.md` 与 `assets` 的行号引用全部清掉，只留符号名 | 3 文件 |
| 6 | S-判断项 量化（5 组 vs 6 短语、非三档制） | `description` 删第 6 组、5 组逐字一致；「结果」改三档制「有条件可以」 | `SKILL.md`、plan |
| 7 | S-判断项 `description` 无引号脆弱 | frontmatter `description` 改双引号 quoted scalar | `SKILL.md` |
| 8 | S-抑制 AGENTS.md 旧节号 | plan 不再新增 `AGENTS.md §3` 引用，改指 `OpenApiDocument.ts` / `ApiSchemas.ts` | plan「影响面」 |
| 9 | Spec (a)1 路线 A 漏 `DOMAIN_RULES` | 路线 A 加第 4 步（含 fail-closed 理由）、路线 B 原有第 3 步保留；决策树节点同步 | `SKILL.md` |
| 10 | Spec (a)2 漏 `api-permissions.test.ts` | 路线 A 第 6 步 / 路线 B 第 5 步；`source-of-truth.md` 新增「测试同步」5 行表 | `SKILL.md`、`source-of-truth.md` |
| 11 | Spec (a)3 触发词非逐字 | 「新增 App 接口并登记到目录」→「新增 App 接口」，与 plan 5 组一致 | `SKILL.md` |
| 12 | Spec (a)4 证据类型不合规 | 见 #1，删「证据 2 格式检查」「证据 3 探针」，补逐文件改动摘要 | plan |
| 13 | Spec (a)5 `.agents/skills/` 7 个技能漏查、无加载机制证据 | plan 补两套目录 **7 / 4→5** 查重；`core-rules.md` §触发词路由加 1 行带完整路径；`SKILL.md` 写明 `@skill:` 直指路径与两套目录并存；结论改「有条件可以」 | plan、`core-rules.md`、`SKILL.md` |
| 14 | Spec (b)1 多第 6 组触发词 | 删除，见 #6 | `SKILL.md` |
| 15 | Spec (b)2 状态变更说明未解释多出文件 | 本段补 1 条列明 3 处文件来源 | plan |
| 16 | Spec (c)1 `115+` 失实 | 见 #1 | plan |
| 17 | Spec (c)2 mermaid `&lt;Route&gt;` 转义 | 边标签改「/api/AppBookRequest/ 开头」「/api/app/ 开头」，全文不含 HTML entity | `SKILL.md` |
| 18 | Spec (c)3「navigation 3 条用直接对象」不实 | 改为 **2 条直接对象 + 1 条 `anonymousEndpoint("getAboutInfo")`**；`/api/app/*` 的 4 条用 `appEndpoint` 也写明；assets 片段 5 同步 | `SKILL.md`、`endpoint-contract.md`、assets |
| 19 | Spec (c)4 `<<placeholder>>` 双尖括号 | 3 处改 `<placeholder>` 单尖括号，头部补口径说明（与 catalog `<bookId>` 一致） | assets |
| 20 | Spec (c)5 handler 转包 `app-feature-delivery` 不实 | 删「由该技能负责」，改写其真实范围（公告 / 通知 / 运营位）与「不能当作上游依赖」；plan「查重与扩展点」同步 | `SKILL.md`、plan |

- **其余实测相符未改**：29 = 25 + 4、5 分类、双语 45 / 45、组件 45 `t()`、29 `it()`、7 清单行号、4 标题数字（`:339` / `:353` / `:384` / `:513`）、4 helper 表、`hasApiExplorerVersionGate()` / `apiExplorerParameters()` 派生、`access.ts:44/74/123/204`、`api-permissions.ts:45/168`、`Constants.ts:274`、ENDPOINT-004/005/006、探针已删、`legacy` 口径、3→4 处更正。
- **探针**：`.agent-tmp/api-explorer-review5-probe.mjs` **68 项**，2 轮：第 1 轮 I2 中断 + F2 / F5 两处 FAIL（`<placeholder>` 计数漏了头部说明、`assets` 残留 `:386-390` / `:384` / `:213` / `:274` 共 4 处行号引用），第 2 轮 **68 PASS / 0 FAIL**；FAIL 中 F5 指向真实残留，已清掉 assets 全部行号引用并同步 plan 字节数 **4135 → 4244**、合计 **32607 → 32716 B**。探针只作自验，跑完删除。
