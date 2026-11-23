# microfeed 长期记忆

> 只留跨会话仍成立的**规则与指针**；具体案例、数字底稿、事故实例一律不进本文件（每轮注入，写具体内容=重复浪费），下沉到 `.workbuddy/memory/YYYY-MM-DD.md` 日志，规则里只留「详见当日日志」指针。本文件是每轮自动注入的浓缩红线；项目骨架在唯一的根 `AGENTS.md`（工具链自动全量加载），规则全文 `docs/agents/core-rules.md`，技术细节 `docs/agents/project-notes.md`。

## 文档地图

- `AGENTS.md`（项目根，**唯一标准入口**）：`## Agent skills` 块 + 项目骨架 §0~§8（用途 / 技术栈 / 分层铁律 / 模块清单 / 扩展点速查 / 文档索引 / 常用命令 / 注释规范），节间 `---` 分隔。
- 规则全文 `docs/agents/core-rules.md`、技术细节 `docs/agents/project-notes.md`、`docs/zh/01`~`14` 中文协作分册、`docs/agents/` 14 册本机领域分册，命中触发词后 `Read`。
- `docs/plan/`：计划与设计——`featureList.md` 功能总账、`feature-template.md` / `fix-plan-template.md` 两模板、各 `YYYY-MM-DD-*.md` 设计文档；`docs/bugs/bugsList.md` 是 Bug 总账。`.tasks/` 放在途规范，`.scratch/<slug>/` 放票据与探针（不入库）。

## 开工前置门

- **门禁只由用户手动触发**：普通任务不跑 `yarn test/typecheck/check`、`scripts/check-*`、构建、dev server；**测试只写不跑**，唯一触发是 `.microfeed-gate-subset`。自验用只读探针（sqlite `mode=ro`、`EXPLAIN QUERY PLAN`、行数、字节数），数字写进注释或票据。
- 用户当场明确要求「跑测试 / 验证 / 起服务」时按指定范围执行；范围未指定先问，不自行扩大。
- **进程日志固定动作**（两分支对称）：功能 → `featureList.md` 加一行（📋规划中）→ 复制 `feature-template.md` 建 plan 回填链接 → 先交确认 → 实现后回写 ✅；Bug → `bugsList.md` 加一行（🟡定位中）→ 需设计则建 fix-plan → 先交确认 → 修复后回写 🟢。功能、Bug 两载体分开。

## 进程日志（功能 + Bug 两载体）

- 功能 `docs/plan/featureList.md`（📋规划中 / 🔨进行中 / ✅已完成）、Bug `docs/bugs/bugsList.md`（🟡定位中 / 🔧修复中 / 🟢已修 / ✅已验证），合起来是按时间排序的进程日志；两分支动作对称。
- **两层分工**：列表行状态 = 进度总开关；plan 设计文档 = 执行细节。改进度只动列表状态。
- **三层不打架**：两列表 = 总账；`docs/agents/feature-registry.md` = 阶段视图（30 行上限）；`.scratch/<slug>/issues/` 工单 = plan 之下的多票拆解层。

## 反虚假报备（完成状态必须绑真实证据）

- 状态标 ✅🟢 不是 agent 说了算：plan「完成记录」段必须贴可复核证据至少其一——`git diff --stat` / 测试构建真实输出（须来自用户手动触发的门禁）/ commit hash；禁止只写「已完成」「修好了」。
- 用户可 `/process-log-audit` 抽查任意 ✅🟢 记录；FAIL 则回滚状态、注明「抽查打回：<原因>」、列清缺哪类证据。全文见根 `AGENTS.md` §0。
- **数据迁移类功能不以「代码写完 + 单测通过」为完成标准**：核心是修存量数据时，必须贴库内真实收敛证据（`d1_migrations` 已含该编号 + 探针显示目标列只剩一种形态），代码侧证据只能写「代码就绪」。（有抽查打回先例，详见当日日志。）

## 提交与分支

- 提交前 `git diff --check` 无输出；只提交任务范围文件；不提交 `main`、不自动建分支/提交/push；分支 `<type>/<short-kebab-case>`；中文单行 `type(scope): 描述`；改 i18n 须 `yarn i18n:check`。
- 保留不相关改动，绝不为清理分支 stash/reset/discard/stage；必要时用独立 worktree。全文见规则册 §git 提交检查。

## 内容回复量化

- 结论三档制：可以 / 不可以 / 有条件可以（写明条件）；禁「应该可以」「大概」「理论上可行」等模糊结论。
- 禁无数字程度词（好一些、稍微、大幅）与无范围时间词（以后、近期、尽快）；比较给前后两个数，承诺给具体日期或触发条件。
- 量化断言：「优化了」给前后两个数；「没问题」说明验证了什么、没验证什么；「够用」给余量数字与耗尽条件；缺数据写明缺什么、从哪取；引用实测数据带时间与范围。全文见规则册 §内容回复量化。

## 待拍板点呈现规范（设计决策分叉时的固定格式）

凡设计/方案出现「多个可行方向、需用户拍板」的分叉，**每一点**给全四段（缺一不可，禁只甩选项摘要）：

1. **根因**：分叉怎么产生的——回溯原始需求 + 现状约束的碰撞点，禁只列选项不讲来路。
2. **方案枚举 + 量化对比**：列所有可行方案（≥2），每方案给量化维度（工作量天数 / 改动文件数 / 测试用例数 / 人工成本 / 风险），禁无数字程度词。
3. **建议 + 理由 + 代价**：明确推荐一个（不骑墙），给理由并诚实写明代价/局限。
4. **落记忆**：结论写入 `.workbuddy/memory/`，跨会话可查复核。

> 跨项目通用版在用户级记忆；本条为项目内落地。首个实践案例（Pi 规则执行器三分叉）详见当日日志。

## 协作红线

- i18n 占位符只能 `{{key}}` 双花括号（单花括号不替换且 tsc 拦不住）；`t()` 不强校验键名，坏键运行时静默显原始键名，新键写完必须 grep 两份语言文件确认真实存在。
- 注释禁「要…而不是…」「不是…而是…」与黑话「落地/钉死/对齐」；中文注释、术语保留英文。fast-fail：不捕获错误、不做 fallback；禁 mock/伪造/workaround；禁程序化改代码（heredoc/python/sed 改源码）；禁 ASCII Art（用 mermaid）。
- 临时文件/脚本放项目根 `.agent-tmp/`（已 gitignore），执行完删除；浏览器工具装 `.agent-tools/`（持久，一次安装复用）。UI 调试用 Playwright MCP；造数据/断言走测试接口，浏览器只验渲染交互；配置见 `docs/agents/local-env.md`。
- 参考页面/链接必须读全（含子组件、样式、数据来源）；不绕行既有依赖、禁造轮子；用户改动后重读文件再继续；插入问题即时回应后继续原任务；用户指出错误后不重复复述。
- UI 复刻以**源码**为准：拿截图当前提前先 `git log -- <图片路径>` 核日期（截图常落后于源码）；几何量按截图缩放比反算再比。
- 功能实现一次写完整，不在初步实现后停下要求用户测试；不评判工作量。全文见根 `AGENTS.md` §8 与规则册 §行为管理。

## 关键架构事实（改动前先默念）

- **时间格式按写入方分两域（ADR-0088）**：本项目域（`pi_*` / `webhook_*` / 6 个 store 表 / `ext_*` TEXT 列）锁 `T19`；上游·框架域（`items` / `pages` / `channels` / `settings` / `auth_*` / `oauth_*`）沿用写入方 `ISO`。写库只走 `src/shared/DateTime.ts`，读取只走 `toInstant`（**禁 `new Date(值)`**），SQL 排序/范围比较一律 `unixepoch()`；日聚合键用 `toDayKey`，禁与时刻列混用。存储格式不泄漏到界面：展示唯一入口 `formatAdminDateTime` / `formatAdminDbDateTime`，组件禁自拼 `replace(" ","T")+"Z"`。
- `src/server/` 只能用绑定/D1/R2/运行时，`src/client/` 只浏览器，`src/shared/` 中立；server 不 import client，React 不 import server。分层图与三条铁律见根 `AGENTS.md` §3。
- OpenAPI 真源 `src/shared/OpenApiDocument.ts` 与 `ApiSchemas.ts`；生成产物绝不手改；后台分页大小取 `normalizeAdminItemListLimit(webSettings.itemsPerPage)`。
- 上游 origin=andylxy/microfeed 活跃：新逻辑放 `ext_*`/新文件，上游文件只插行级改动。
- 架构决策先写 ADR 再引用（`check-adr.ts` 扫 migrations 注释里的 `ADR-NNNN`）；ADR 状态只有 `Accepted`(+括注) / `Proposed`，编号空间在 `docs/novel-cms/adr/`。
- 权限码三镜像 = `Constants.ts` + `rbac/seed.ts` + migration；快照唯一入口 `rbac/snapshot.ts`，改真源写入点须同批 `db.batch` 重算；板子租约必须放行 `*`。
- 加页面 ≠ 加权限码：新增页面必做 `AdminPageGuards.ts` 登记；守卫码管打开，`ext_permission_nodes` 管侧栏。扩展点速查见根 `AGENTS.md` §5。
- **Pi 执行器收口只有一条规则（ADR-0091，2026-11-22 第六轮推翻判据机器）**：本轮 agent 跑成功（没抛异常）即 `completeTaskByRule` 标 done。**没有「完成判据」这个概念**——四态判据 DSL / `autoCompletable` 开关 / 预判·后判双通道 / 判据输入列归人那套整体废除（ADR-0090 已 Superseded）。参照系 talorys：automation 与 task 完全解耦、无判据概念。保留：G1-a 空闲闸门、`completeTaskByRule` 幂等+审计 `source='rule'`+同批取消未决提议、`writeTaskUpdate` 只开放 `title`/`priority`（理由从「判据输入归人」改为**「说明/截止时间归人维护」**，边界独立成立）。`ext2`（判据 JSON / 自动完成开关）已退役，迁移 0215 清空存量。工具名单双真源：`PI_TOOL_NAMES`（对话 21）+ `PI_EXECUTOR_TOOL_NAMES`（执行器 4），加工具必须同时改装配与测试断言。风险：只证明跑成功、不判断干了多少活。
- 「超管」判定 = `hasPermission(locals, PERMISSION_CODES.WILDCARD)`；无 `isSuperAdmin` 助手。UI 显隐写操作：astro frontmatter 服务端算 `canXxx` 传 prop，React 只按 prop 渲染，端点仍走 `:manage` 守卫二次鉴权。
- 本地 D1 真库在 `.microfeed/instances/<name>/local-state/`，操作实例库必须同时带 `--persist-to` 与 instance 的 `--config`；`yarn manage` 默认远程生产库，本地须 `--local`。参数见 `docs/agents/local-env.md`。
- 本地 E2E 验证账号 = `probe-admin@local.test`（口令只在用户级记忆，勿写本项目记忆以免进 git）。用户本人本地账号 = `xi.ernest@gmail.com`。Pi 全系**只按 `owner_user_id` 隔离、无租户层**；造「给用户看效果」的数据必须挂用户本人账号，挂 probe-admin 下用户自己登录后必然 0 条（已踩）。
- **D1/SQLite 部分唯一索引 `WHERE col IS NOT NULL` 会退化全表扫描**：参数化查询 `WHERE owner_user_id=? AND col=?` 时 EQP 为 `SCAN`（绑定参数无法让 SQLite 证明查询蕴含索引谓词）。要索引查找就用**全量唯一索引**，靠写入 `NULL` 让唯一约束放行多条无键行（`pi_task.ext3` 幂等键即此形态，迁移 0214）。写索引前先跑 `EXPLAIN QUERY PLAN` 验，别靠假设。

## 指针与在途

- 唯一标准入口 `AGENTS.md` §0 / §3 / §5 / §6 / §8；规则全文 `docs/agents/core-rules.md`；技术细节 `docs/agents/project-notes.md`；功能分册 `docs/zh/01`~`14`，本机领域分册 `docs/agents/` 14 册；命中触发词后 `Read`。
- 在途（Proposed，未执行）：助手模块 `.tasks/2026-11-10-assistant-module-spec.md`（v3，cron 硬依赖）；Pi 方案 `.tasks/2026-11-09-pi-ai-module-spec.md`（v3，与助手模块共用编号空间，不得同时执行）。
