# AGENTS.md — microfeed

> 项目的**标准 agent 入口**：常驻骨架（用途 / 技术栈 / 分层铁律 / 模块清单 / 扩展点）+ agent 工程技能配置入口；具体操作步骤、护栏、验收流程拆到 `docs/` 各分册，按需查阅（见 §6）。
>
> 规则全文 `docs/agents/core-rules.md`，技术细节 `docs/agents/project-notes.md`；`.workbuddy/memory/MEMORY.md` 每轮自动注入浓缩红线。

---

## Agent skills

命中触发词先完整读 `.agents/skills/<skill-name>/SKILL.md`；完整触发表见规则册 §触发词路由。六个 canonical 技能：`develop-microfeed`（改仓库代码）/ `document-microfeed`（改文档）/ `develop-microfeed-theme`（默认主题开发）/ `export-microfeed-theme`（主题 init、export、fork）/ `deploy-microfeed`（部署与实例）/ `manage-microfeed-content`（内容增删改查与媒体上传）。

### 代码注释

新增/修改代码用中文注释解释「为什么这么写」，术语保留英文，不过度注释；fast-fail、不绕行既有依赖、一次写完整。规则全文见 §8 与规则册 §行为管理。

### 本地数据位置（强制指针）

本地 D1/R2/DO 操作前**必须先完整读 `docs/agents/local-env.md` 的「本地 D1/R2/DO 操作的真库与参数」节**：真库在 instance 专属 `local-state/`；裸 `wrangler d1 --local` 会建平行陈旧库；一切本地 D1 操作必须同时带 `--persist-to` 与 instance 的 `--config`。

### 浏览器 UI 调试（Playwright MCP）

工具装在 `.agent-tools/playwright-mcp/`（持久，一次安装复用）；WorkBuddy MCP 入口 `playwright`（独立 Chromium）与 `playwright-cdp`（附着系统 Chrome，默认关闭）。配置、CDP 启动命令与「测试接口优先、浏览器只验渲染交互」的分工见 `docs/agents/local-env.md` §浏览器 UI 调试环境。

### Issue tracker

票据与 spec 以 markdown 存在 `.scratch/<feature-slug>/`（一票一文件，blockers-first），功能清单在 `docs/agents/feature-registry.md`。See `docs/agents/issue-tracker.md`.

### Triage labels

五个标准 triage 角色，标签名 = 角色名（`needs-triage` / `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`）。See `docs/agents/triage-labels.md`.

### Domain docs

Single-context 布局：领域语汇与 ADR 在 `docs/novel-cms/adr/`，授权语境在根 `CONTEXT.md`。See `docs/agents/domain.md`.

---

## 0. 开工前置门（自动触发，无需提醒）

**本节是硬前置规则。** 聊天里出现「改功能 / 加功能 / 新增模块 / 修复 Bug / 架构决策」任一意图时，先出方案待用户「进入执行」再动代码，不接受「先简单实现一版」。

| 触发意图              | 固定动作                                           | 指针                                                             |
| ----------------- | ---------------------------------------------- | -------------------------------------------------------------- |
| 改功能 / 加功能 / 新模块   | 先查重（给证据）→ 优先扩展既有实现 → 不能附加才新建；方案落 `.tasks/`     | `docs/zh/09-new-module.md` §0                                  |
| 修复 Bug / 行为不对     | 定位到具体文件与行，出方案待确认；票据落 `.scratch/<slug>/issues/` | `docs/agents/issue-tracker.md`                                 |
| 架构决策 / 加迁移 / 加权限码 | 先写 ADR 再引用；权限码三镜像同批改                           | `docs/novel-cms/adr/`、`docs/zh/14-authorization-data-model.md` |
| 部署 / 实例变更         | 按部署技能流程；删资源先 dry-run 再取得批准                     | `.agents/skills/deploy-microfeed/SKILL.md`                     |

**触发后的固定动作**（按意图分流，两条分支对称）：**功能增加/修改**走 `docs/plan/featureList.md` 闭环，**修复 Bug** 走 `docs/bugs/bugsList.md` 闭环——都是「列表加一行（状态=📋规划中/🟡定位中）→ 建对应 plan 设计（复制模板）→ 先给用户过目确认 → 实现后回写那一行状态（✅已完成/🟢已修）」。功能、Bug 是两个不同载体，分开管理。

- **反虚假报备**：状态标 ✅🟢 不是 agent 说了算，plan「完成记录」段必须贴真实证据（`git diff --stat` / 测试构建输出 / commit hash 至少其一），禁止自我叙述；用户可 `/process-log-audit` 抽查。证据要求见两个模板的「完成记录」段。
- **两层分工**：列表行状态 = 进度总开关；plan 设计文档 = 执行细节（落点/影响面/证据）。改进度只动列表状态。
- 模板：`docs/plan/feature-template.md`（功能）、`docs/plan/fix-plan-template.md`（Bug）；测试构建证据须来自用户手动触发的门禁，普通任务不得为凑证据自行运行（见下方门禁规则）。

**最高指令：门禁仅在手动触发时运行**：普通任务不跑 `yarn test` / `typecheck` / `check` / 构建 / `scripts/check-*.ts` / dev server；测试只写不跑；唯一触发 = 用户手动 `.microfeed-gate-subset` 技能。用户当场明确要求「跑测试 / 验证 / 起服务」时按指定范围执行，范围未指定先问。规则全文见 `docs/agents/core-rules.md` §最高指令；§7 的命令清单受本节约束。

**进程日志三层，互不覆盖**：总账 = `docs/plan/featureList.md`（功能）+ `docs/bugs/bugsList.md`（Bug），状态列是进度总开关；阶段视图 = `docs/agents/feature-registry.md`（上限 30 行、30 天移出，词表见 `feature-log.md`）；拆解层 = `.scratch/<slug>/issues/NN-*.md` 工单（见 `issue-tracker.md`）与 `.tasks/` 方案，五个 triage 标签见 `triage-labels.md`，改动在 git log。

---

## 分册索引（命中触发词后加载对应分册）

| #  | 触发词                                                                                                                                             | 分册              | 路径                                       |
| -- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ---------------------------------------- |
| 01 | 实现、修复、重构、加功能、改逻辑、更新 CI、提交、发布、开 PR、缓存、缓存异常、.vite                                                                                                 | 开发流程            | `docs/zh/01-dev-workflow.md`             |
| 02 | 代码放哪、导入边界、新增目录、新增文件放哪、跨层依赖、架构分层                                                                                                                 | 源码架构            | `docs/zh/02-source-architecture.md`      |
| 03 | 部署、实例、初始化、连接、开发、快照、状态、销毁、域名、Access、内置登录、更新、多实例、备份迁移、快照保留                                                                                        | 部署与实例管理         | `docs/zh/03-deploy-cloudflare.md`        |
| 04 | 主题初始化、主题导出、主题 fork、主题检查、开发主题、主题仓库、安装主题                                                                                                          | 主题仓库            | `docs/zh/04-theme-repos.md`              |
| 05 | API、接口、OpenAPI、契约、schema、鉴权、Bearer、端点、生成 openapi/llms                                                                                           | API 契约与文档       | `docs/zh/05-api-contract.md`             |
| 06 | 内容管理、发布内容、创建/更新/删除条目、上传媒体、图片/音频/视频、CLI                                                                                                          | 内容管理 CLI        | `docs/zh/06-content-cli.md`              |
| 07 | 前端、组件、UI、shadcn、样式、光标、禁用、无障碍、组件库、分组树、AdminGroupTree                                                                                             | 前端组件与交互样式       | `docs/zh/07-frontend-and-styles.md`      |
| 08 | 数据库、表结构、建表、迁移、索引、触发器、D1、schema、ALTER、D1 额度、全表扫描、查询优化、索引优化                                                                                       | 数据库规范           | `docs/zh/08-db-schema.md`                |
| 09 | 新建模块、新功能、新资源、怎么开始、目录和文件规划、注意事项、新增页面、页面守卫、要不要加权限码                                                                                                | 新建模块（含新页面权限判定）  | `docs/zh/09-new-module.md`               |
| 10 | 项目文档在哪、怎么看文档、docs 目录、文档站、ADR、规则放哪                                                                                                               | 文档位置与查看         | `docs/zh/10-docs-view.md`                |
| 11 | 功能修改、改功能、加功能、改逻辑、需求变更、改接口、新端点、改行为                                                                                                               | 功能新增与修改         | `docs/zh/11-feature-modification.md`     |
| 12 | 用户、角色、权限、RBAC、username、signup_source、注册来源、用户管理、auth_user、role_permissions、login_credential、登录凭证、封禁、角色守卫                                         | 用户体系与变更         | `docs/zh/12-user-system-schema.md`       |
| 13 | 链路、中间件、关卡、请求流程、鉴权流程、权限判定、401、403、426、429、防重放、限流、版本门、配额、guard、middleware                                                                         | 请求链路与关卡         | `docs/zh/13-request-pipeline.md`         |
| 14 | 授权模型、权限码、加权限码、rbac:gen、rbac:check、rbac-catalog、seed.ts 标记区、RbacPermissionDocs、ext_user_roles、ext_user_permissions、权限快照、权限树、快照重算、permissionId、级联 | 授权数据模型 + 权限码生成器 | `docs/zh/14-authorization-data-model.md` |

> 已完成 / 作废的工作记录与历史提案统一放 `docs/zh/archive/`，不索引、不路由：
>
> - `role-extension-plan.md`
> - `user-system-optimization-spec.md`
> - `2026-11-02-admin-user-groups.md`
>
> 现行规范以对应分册（12 / 13 / 14 册）与 ADR 为准。组件使用指南（AdminGroupTree 分组树）挂在 07 册下作附录：`docs/zh/admin-group-tree.md`，由 07 册正文指针进入。

---

---

## 1. 代码注释与协作规范（新增/修改代码必守）

> 本规范对 agent 生效靠三处：本节 + 上方 Agent skills「代码注释」子块 + `.workbuddy/memory/MEMORY.md`（每次会话自动注入）。

- **注释**：一律中文，术语保留英文，不过度注释；复杂逻辑写「为什么这么写」。Python 文件头不加 docstring / shebang。禁「要…而不是…」「不是…而是…」句式与黑话；禁 ASCII Art，画图用 mermaid。
- **fast-fail**：出错位置就地崩溃，不捕获错误、不做 fallback；禁 mock、伪造、只为过测的 workaround；`import` 不包 try-except。
- **不绕行既有依赖**：禁造轮子、禁手写 parser 解析成熟格式、禁简化设计；禁程序化改代码（heredoc / python / sed / perl 改源码）。
- **协作**：一次写完整，不在初步实现后停下要求用户测试；用户改动后重读文件；插入问题即时回应后继续原任务；用户指出错误后不重复复述；不评判工作量。
- **临时文件**：一次性内容放 `.agent-tmp/`（已在 `.gitignore`，用完删除），工具装 `.agent-tools/`（持久，一次安装复用）。
- **回复**：结论三档制（可以 / 不可以 / 有条件并写明条件），给前后两个数，缺数据写明从哪个命令取。

规则全文见 `docs/agents/core-rules.md` §内容回复量化 / §行为管理；本机命令细节见 `docs/agents/local-env.md`。**硬性红线（常驻，违反即违规）** 8 条、**内容回复量化（协作规范）**（三档制、禁模糊词、断言给前后两个数、缺数据写明来源）、**行为管理（协作规范）** 13 条与 6 条提交检查亦在规则册。
