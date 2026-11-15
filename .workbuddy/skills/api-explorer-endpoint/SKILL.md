---
name: api-explorer-endpoint
description: "把新增的 App 接口登记进 microfeed 后台 `/admin/api/explorer/` 的分组树目录。This skill should be used when the user asks to 把 X 接口加到 API Explorer、把 X 接口加到 API 浏览器、新增 App 接口、API 目录加端点，或询问「新增接口怎么添加到 API Explorer」。技能给出两条命名空间的必改清单、目录条目 helper 选择、测试硬编码同步指针与真源核对路径。handler 实现、权限码三镜像与 D1 迁移由既有端到端流程处理，本技能不覆盖。"
agent_created: true
---

# 把新增接口登记到 API Explorer

## 适用范围与边界

`/admin/api/explorer/` 是**静态目录页**：目录真源只有一个文件 `src/shared/ApiExplorerCatalog.ts`（当前 **29** 个端点 = `/api/AppBookRequest/*` **25** + `/api/app/*` **4**），按 5 个 `categoryId` 分组展示。新增接口时页面组件、Astro 入口、双语 i18n **零改动**。

**技能位置与触发**：本技能位于工具链项目级技能目录 `.workbuddy/skills/api-explorer-endpoint/`。仓库另有 `.agents/skills/`（**7** 个技能，`AGENTS.md:11` 指向该目录）；两套目录并存，触发词路由登记在 `docs/agents/core-rules.md` §触发词路由。当前会话技能索引未刷新时，可用 `@skill:".workbuddy/skills/api-explorer-endpoint/SKILL.md"` 直指路径加载。

本技能只管「把一个新端点写进目录，并保证它和后台路由表、权限分发表对得上」。以下事项**不覆盖**：handler 业务逻辑、D1 迁移、权限码三镜像（`Constants.ts` + `rbac/seed.ts` + migration）、后台管理页、App 端拉取与真机联调。`.workbuddy/skills/app-feature-delivery/SKILL.md` 只覆盖「公告 / 通知 / 运营位」类后端主动下发功能的端到端流程，触发词不含「新增接口」，不能当作本技能的上游依赖。

新增**端点**不需要动 `AdminPageGuards.ts`（只有新增页面才登记）。这两组端点未登记进 `src/shared/OpenApiDocument.ts` 的 `OPENAPI_DOCUMENT`，因此 OpenAPI 生成产物（JSON / YAML / Scalar / llms）也零改动，且绝不手改。

## 决策树：先判命名空间

```mermaid
flowchart TD
  A[新增接口路径] --> B{前缀}
  B -->|/api/AppBookRequest/ 开头| C[路线 A]
  B -->|/api/app/ 开头| D[路线 B]
  C --> C1{是否走网关凭证门}
  C1 -->|是| C2[contentEndpoint 或直接对象 + DOMAIN_RULES]
  C1 -->|否，网关匿名| C3{handler 自验令牌?}
  C3 -->|是| C4[selfEndpoint]
  C3 -->|否| C5[anonymousEndpoint]
  D --> D1[appEndpoint + access.ts 前置分支 + DOMAIN_RULES]
```

`envelope: "legacy"` 只表示 `{code, data, msg}` 三字段形状（沿自 `src/server/tcm/envelope.ts` 的旧 .NET 包装），**目录里 29 个端点全部是当前在用接口**。用户可见文案统一说「三字段信封」，禁止写「旧版信封」。

## 路线 A：`/api/AppBookRequest/<Route>`

| # | 文件 | 动作 | 条件 |
|---|---|---|---|
| 1 | `src/pages/api/AppBookRequest/<Route>.ts` | 只导出 `GET` 或 `POST` 其中一个 | 全部 |
| 2 | `src/server/api/access.ts` `APP_BOOK_REQUEST_ROUTES` | 加路由名（首字母大写的 `Route`），供 middleware 规范化大小写 | 全部 |
| 3 | `access.ts` `CONTENT_SUFFIXES` / `ANONYMOUS_ROUTES` | 二选一登记；前者是 `auth` 判定真源 | 全部 |
| 4 | `src/server/api/api-permissions.ts` `DOMAIN_RULES` | 加一条 `{prefix, read, write}`，码与目录 `permissionCode` 一致 | 仅内容端点（`login-credential`）。漏登记时 `requiredApiPermission()` 返回 `null`，中间件按拒绝处理（fail-closed） |
| 5 | `src/shared/ApiExplorerCatalog.ts` `API_EXPLORER_ENDPOINTS` | 从下表选 1 种形态加 1 条 | 全部 |
| 6 | `tests/unit/api-permissions.test.ts` | 内容端点加 `CONTENT` 清单与 `gateOf` 断言；匿名端点加 `ANONYMOUS` 清单 | 全部，按端点类型选一侧 |
| 7 | `tests/unit/components/api-explorer-catalog.test.ts` | 按 `references/endpoint-contract.md`「测试硬编码详表」逐项检查 | 按新端点特征 |
| 8 | `docs/plan/featureList.md` | 加 1 行（📋 规划中 → 建 plan 回填链接 → ✅ 已完成） | 全部 |

三张注册表的关系（`api-explorer-catalog.test.ts` 断言）：`CONTENT_SUFFIXES` 与 `ANONYMOUS_ROUTES` **互斥**，两者并集 = `APP_BOOK_REQUEST_ROUTES`。漏登记会被 `scripts/check-endpoint-registration.ts` 的 `ENDPOINT-004`（不在 ROUTES）、`ENDPOINT-005`（既非内容也非匿名）、`ENDPOINT-006`（表里无 handler 文件）抓到。

### 条目形态选择

| 形态 | 适用场景 |
|---|---|
| `contentEndpoint(...)` | content 分类 + 网关凭证门 |
| `anonymousEndpoint(...)` | 网关匿名、handler 不自验令牌 |
| `selfEndpoint(...)` | 网关匿名、handler 内 `requireAppUser` 自验 `mflc_` 令牌 |
| 直接对象字面量 | `auth=login-credential` 且分类不是 content 的 **AppBookRequest** 端点（当前 navigation **2** 条） |
| `appEndpoint(...)` | 路线 B 的 `/api/app/*` 全部端点 |

4 个 helper 的完整签名、固定值、默认 `responseExample` 与真实条目摘录只记在 `references/endpoint-contract.md`；真源路径与逐字段核对方式只记在 `references/source-of-truth.md`。`options` 可传 `params` / `responseExample` / `errorExample` / `exampleNote` / `headAlias`。

## 路线 B：`/api/app/<route>`

| # | 文件 | 动作 |
|---|---|---|
| 1 | `src/pages/api/app/<route>.ts` | 导出 `GET`；若同时 `export const HEAD = GET` 则目录条目加 `headAlias: true` |
| 2 | `src/server/api/access.ts` `apiPathDetails()` | 加前置分支，返回 `{canonicalPath, kind: "integration", legacy: false}`。现有 4 条分支分别对应 search-permission / mingci-permission / version / announcements；`legacy: false` 的理由与分支位置见 `references/source-of-truth.md` |
| 3 | `src/server/api/api-permissions.ts` `DOMAIN_RULES` | 加一条 `DomainRule`（`prefix` / `read` / `write`；双码任一门另加 `readAnyOf`），码与目录 `permissionCode` 一致 |
| 4 | `src/shared/ApiExplorerCatalog.ts` | 用 `appEndpoint(route, summary, categoryId, permissionCode, options?)` 加 1 条 |
| 5 | `tests/unit/api-permissions.test.ts` | 按现有 `describe` 的 4 条断言镜像结构（integration / 尾斜杠 / 权限码 / 无 deprecation 头）补一组 |
| 6 | `tests/unit/components/api-explorer-catalog.test.ts` | 必加 `APP_ENDPOINT_ROUTES` 与 `PLAIN_RESPONSE_FIELDS` 两组清单；其余按「测试硬编码详表」检查 |
| 7 | `docs/plan/featureList.md` | 加 1 行 + plan |

`permissionCode` 类型是 `PermissionCode | readonly PermissionCode[]`；双码任一门（如 `search-permission`）传数组。若需要新增权限码，走三镜像并带 `ADR-NNNN` 注释，这部分不属本技能范围。

## 必同步的测试硬编码

`tests/unit/components/api-explorer-catalog.test.ts` 当前 **29 个 `it()`**。端点总数断言从 `APP_BOOK_REQUEST_ROUTES.length + APP_ENDPOINT_ROUTES.length` 派生，**不用改**。按新端点特征逐项检查 **7 处清单 + 4 处标题数字**，完整名称、行号与触发条件见 `references/endpoint-contract.md`「测试硬编码详表」；`tests/unit/api-permissions.test.ts` 的 2 张清单与逐端点断言见 `references/source-of-truth.md`「测试同步」。本文出现的行号引用会随编辑漂移，一律以符号名为准。

典型场景：新增一个匿名 POST 端点、参数取参复用现有 helper → 必改 **4 个文件**（handler、`access.ts` 2 处登记、catalog 1 条、`featureList.md` 1 行），`api-explorer-catalog.test.ts` **0 处**；`api-permissions.test.ts` 的 `ANONYMOUS` 清单按覆盖度加 1 项（第 5 个文件，漏加不会让测试失败）。

## 零改动清单（全部自动派生）

- `src/components/admin/api/ApiExplorerApp.tsx`：分组按 `categoryId` 过滤、根节点计数取 `API_EXPLORER_ENDPOINTS.length`、默认选中取数组首项
- `src/pages/[adminPath]/api/explorer/index.astro`
- `src/shared/i18n/en.ts` / `zh-CN.ts`：键集合与镜像关系见 `references/source-of-truth.md`「i18n 与分层核对」；只有新增 UI 文案才加键，加键必须双语镜像 + 组件用字面量调用
- curl 命令、`Authorization` / `Content-Type` / `app-version` 参数行：由 `apiExplorerParameters()` 与 `buildApiExplorerCurl()` 从目录派生，禁止手写
- `hasApiExplorerVersionGate()`：判据与自动覆盖范围见 `references/endpoint-contract.md`「派生函数」
- OpenAPI 生成产物

## 收尾自检

1. `sourceFile` 指向真实文件，且导出的方法与目录 `method` 一致
2. `id` 唯一、`permissionCode ∈ PERMISSION_CODES`、`auth === "login-credential"` 当且仅当有权限码
3. 内容端点已在 `DOMAIN_RULES` 登记；可用只读方式核对 `requiredApiPermission("<新路径>/", "GET")` 的返回形态
4. 双语键集合与组件 `t()` 集合仍逐键对称；`flatten()` 完整路径比对，禁止手写 TS 源码解析
5. 只读探针自验（`git diff --check`、行数、字节数），跑完删除 `.agent-tmp/` 下的探针
6. plan「完成记录」段贴 git 原生输出（`git diff --stat` / `git diff --no-index --stat` 覆盖未跟踪文件），再按状态回写 `featureList.md`

## 项目红线（违反即打回）

- **测试只写不跑**；门禁只由用户手动触发 `.microfeed-gate-subset`，普通任务不自行运行 `yarn test` / `typecheck` / `check` / 构建 / dev server
- **禁程序化改代码**：不写脚本自动改写源码，条目由人工 `Edit` 填入；本技能不含 `scripts/` 目录
- fast-fail：不捕获错误、不做 fallback、禁 mock / 伪造 / workaround
- 注释规范：中文注释、术语保留英文；禁「要…而不是…」「不是…而是…」句式；禁黑话；不过度注释
- 结论三档制（可以 / 不可以 / 有条件可以），断言与回复都给具体数字，禁模糊程度词
- 功能实现一次写完整，不在初步实现后停下要求用户测试；不评判工作量
- 临时文件放项目根 `.agent-tmp/`，执行完删除

## Resources

- `references/endpoint-contract.md` — `ApiExplorerEndpoint` 字段契约、4 个 helper 完整签名与固定值、测试硬编码详表、响应示例构造、派生函数、真实条目摘录
- `references/source-of-truth.md` — 真源文件清单（路由表、网关、权限、取参 helper、端点注册检查脚本）、测试同步落点与逐字段核对路径
- `assets/endpoint-entry.template.md` — 5 种目录条目模板片段，由人工 `Edit` 填入
