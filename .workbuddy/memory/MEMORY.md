# microfeed 长期记忆

> 只留跨会话仍成立的规则与陷阱；过程与数字底稿在 `.workbuddy/memory/2026-*.md`、`.scratch/`、`.tasks/`。写新条目先并入既有节。本文件是每轮自动注入的浓缩红线；项目骨架在唯一的根 `AGENTS.md`（工具链自动全量加载），规则全文 `docs/agents/core-rules.md`，技术细节 `docs/agents/project-notes.md`。

## 项目文档约定

- `AGENTS.md`（项目根，**唯一标准入口**）：2026-11-13 由原极简入口与原单数骨架文件合并，后者已删除；工具链自动全量加载。结构参照参考项目：`## Agent skills` 块（6 个子块）+ 项目骨架 §0~§8（用途 / 技术栈 / 分层铁律 / 模块清单 / 扩展点速查 / 文档索引 / 常用命令 / 注释规范），节间 `---` 分隔；技能入口、分册索引、新增功能三节与三个「全文见规则册」空壳已并入 §5 / §6 / §8 的行内指针。
- 规则全文 `docs/agents/core-rules.md`、技术细节 `docs/agents/project-notes.md`、`docs/zh/01`~`14` 中文协作分册、`docs/agents/` 14 册本机领域分册，命中触发词后 `Read`。
- `docs/plan/`：计划与设计——`featureList.md` 功能总账（单文件多行表）、`feature-template.md` / `fix-plan-template.md` 两个模板、各 `YYYY-MM-DD-*.md` 设计文档；`docs/bugs/bugsList.md` 是 Bug 总账。`.tasks/` 放在途规范，`.scratch/<slug>/` 放票据与探针（不入库）。
- 两处生效：`AGENTS.md`（工具链自动全量加载）+ 本文件（每次会话自动注入）。

## 开工前置门

- **门禁只由用户手动触发**：普通任务不跑 `yarn test/typecheck/check`、`scripts/check-*`、构建、dev server；**测试只写不跑**，唯一触发是 `.microfeed-gate-subset`，按该技能范围执行。自验用只读探针（sqlite `mode=ro`、`EXPLAIN QUERY PLAN`、行数、字节数），把数字写进注释或票据。
- 用户当场明确要求「跑测试 / 验证 / 起服务」时按指定范围执行；范围未指定先问，不自行扩大。
- **进程日志固定动作**（两条分支对称）：功能增加/修改 → `docs/plan/featureList.md` 加一行（📋规划中）→ 复制 `feature-template.md` 建 plan 并回填链接 → 先交确认 → 实现后回写 ✅已完成；修复 Bug → `docs/bugs/bugsList.md` 加一行（🟡定位中）→ 需设计则复制 `fix-plan-template.md` 建 plan → 先交确认 → 修复后回写 🟢已修。功能、Bug 两个载体分开管理。
- 规则全文见根 `AGENTS.md` §0 与 `docs/agents/core-rules.md` §最高指令。

## 进程日志（功能 + Bug 两载体）

- 功能 `docs/plan/featureList.md`（📋规划中 / 🔨进行中 / ✅已完成）、Bug `docs/bugs/bugsList.md`（🟡定位中 / 🔧修复中 / 🟢已修 / ✅已验证），合起来是按时间排序的项目进程日志；两条分支动作对称。
- **两层分工**：列表行状态 = 进度总开关；plan 设计文档 = 执行细节（落点 / 影响面 / 完成记录证据）。改进度只动列表状态。
- **三层不打架**：两列表 = 总账；`docs/agents/feature-registry.md` = 阶段视图（30 行上限）；`.scratch/<slug>/issues/` 工单 = plan 之下的多票拆解层。层级递进，互不覆盖。

## 反虚假报备（完成状态必须绑真实证据）

- 状态标 ✅🟢 不是 agent 说了算：plan「完成记录」段必须贴可复核证据至少其一——`git diff --stat` / 测试构建真实输出（须来自用户手动触发的门禁）/ commit hash；禁止只写「已完成」「修好了」。证据要求写在两个模板的「完成记录」段。
- 用户可 `/process-log-audit`（用户级技能 `~/.workbuddy/skills/process-log-audit/`）抽查任意 ✅🟢 记录；FAIL 则回滚状态（功能 🔨 / Bug 🔧）、注明「抽查打回：<原因>」、列清缺哪类证据。全文见根 `AGENTS.md` §0。

## 提交与分支

- 提交前 `git diff --check` 无输出；只提交任务范围文件；不提交 `main`、不自动建分支/提交/push；分支 `<type>/<short-kebab-case>`；中文单行 `type(scope): 描述`；改 i18n 须 `yarn i18n:check`。
- 保留不相关改动，绝不为清理分支 stash/reset/discard/stage；必要时用独立 worktree。全文见规则册 §git 提交检查。

## 内容回复量化

- 结论三档制：可以 / 不可以 / 有条件可以（写明条件）；禁「应该可以」「大概」「理论上可行」等模糊结论。
- 禁无数字程度词（好一些、稍微、大幅）与无范围时间词（以后、近期、尽快）；比较给前后两个数，承诺给具体日期或触发条件。
- 量化断言：说「优化了」给前后两个数；说「没问题」说明验证了什么、没验证什么；说「够用」给余量数字与耗尽条件；缺数据写明缺什么、从哪个命令或文件取；引用实测数据带时间与范围。全文见规则册 §内容回复量化。

## 协作红线

- 注释禁「要…而不是…」「不是…而是…」与黑话「落地/钉死/对齐」；中文注释、术语保留英文。fast-fail：不捕获错误、不做 fallback；禁 mock/伪造/workaround；禁程序化改代码（heredoc/python/sed 改源码）；禁 ASCII Art（用 mermaid）。
- 临时文件/脚本/一次性内容放项目根 `.agent-tmp/`（已在 `.gitignore`），执行完删除，仓库不残留；agent-browser / CDP 等工具装到 `.agent-tools/`（持久目录，一次安装复用）。
- 参考页面/链接必须读全（含子组件、样式、数据来源）；不绕行既有依赖、禁造轮子；用户改动后重读文件再继续，删掉 B 就在 A、C 状态下继续；插入问题即时回应后继续原任务；用户指出错误后不重复复述。
- 功能实现一次写完整，不在初步实现后停下要求用户测试；不评判工作量。规则全文见根 `AGENTS.md` §8 与规则册 §行为管理。

## 关键架构事实（改动前先默念）

- `src/server/` 只能用绑定/D1/R2/运行时，`src/client/` 只浏览器，`src/shared/` 中立；server 不 import client，React 不 import server。分层图与三条铁律见根 `AGENTS.md` §3。
- OpenAPI 规范真源 `src/shared/OpenApiDocument.ts` 与 `ApiSchemas.ts`；生成产物（JSON/YAML/Scalar/llms）绝不手改；后台分页大小取 `normalizeAdminItemListLimit(webSettings.itemsPerPage)`。
- 上游 origin=andylxy/microfeed 活跃：新逻辑放 `ext_*`/新文件，上游文件只插行级改动。
- 架构决策先写 ADR 文件再引用（`check-adr.ts` 扫 migrations 注释里的 `ADR-NNNN`）；ADR 状态只有 `Accepted`(+括注) / `Proposed`，编号空间在 `docs/novel-cms/adr/`。
- 权限码三镜像 = `Constants.ts` + `rbac/seed.ts` + migration；快照唯一入口 `rbac/snapshot.ts`，改真源的 9 个写入点须同批 `db.batch` 重算；板子租约必须放行 `*`。
- 加页面 ≠ 加权限码：新增页面必做的是 `AdminPageGuards.ts` 登记；守卫码管打开，`ext_permission_nodes` 管侧栏。扩展点速查见根 `AGENTS.md` §5。
- 本地 D1 真库在 `.microfeed/instances/<name>/local-state/`，操作实例库必须同时带 `--persist-to` 与 instance 的 `--config`；`yarn manage` 默认走远程生产库，本地须 `--local`。真库与参数见 `docs/agents/local-env.md`。

## 指针与在途

- 唯一标准入口 `AGENTS.md`（工具链自动全量加载）§0 开工前置门 / §3 分层铁律 / §5 扩展点速查 / §6 文档索引 / §8 注释规范；规则全文 `docs/agents/core-rules.md`；技术细节 `docs/agents/project-notes.md`；功能分册 `docs/zh/01`~`14`，本机领域分册 `docs/agents/` 14 册；命中触发词后 `Read`。
- 在途（Proposed，未执行）：助手模块 `.tasks/2026-11-10-assistant-module-spec.md`（v3，cron 硬依赖，基线 `ADMIN_PAGE_GUARDS`=44 / `ADMIN_MENU_CODES`=28 / `PERMISSION_CODES`=61 / `ext_permission_nodes`=101）；Pi 方案 `.tasks/2026-11-09-pi-ai-module-spec.md`（v3，与助手模块共用编号空间，不得同时执行）。
