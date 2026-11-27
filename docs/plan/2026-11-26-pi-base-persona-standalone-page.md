# 功能：Pi 共享底座人设拆独立页

- **状态**：进行中
- **日期**：2026-11-26

## 背景与决策

ADR-0100 D5 把「共享底座人设」做成 `pi/agents` 页列表上方的顶部卡片 + 弹层只读 details。用户 2026-11-26 指出职责不分明：底座是**全局系统级配置**（叠加给全站所有 agent），agent 管理页职责是「每条预设 CRUD」，两者语义不同，混在一页让人误以为底座隶属某条 agent。拍板方案 B：拆成第 11 个 Pi 子页 `pi/base-persona`，**复用 `content:pi-agents:read|manage` 码**（不新增权限码）。

- 关联：ADR-0100（底座人设数据化，本改动是 D5 的 UI 归属调整）、ADR-0078（Pi 9 子页拆分，本页照同款接法成为第 11 页）
- 依据：用户 2026-11-26「将共享底座人设另外创建一个页面管理，不要和 /admin/pi/agents/ 页面混在一起，职责不分明」+ 拍板「方案 B」

## 落点

- 层级：`migrations`（节点行）+ `src/pages/[adminPath]/pi`（新页）+ `src/pages/[adminPath]/ajax/pi`（补 GET）+ `src/components/admin/pi`（新 Tab）+ `src/shared`（守卫登记 / 菜单码 / i18n）
- 分层约束：`.astro` 只做守卫 + 组装（`requirePagePermission` 在 astro frontmatter，服务端算 `canManage` 传 prop）；`PiBasePersonaTab` 是 client 组件只按 prop 渲染；端点走 `requireRbac` 二次鉴权。不 import 跨层。
- 是否新增模块：是（新页面），走 09 册 §0 查重后的新建流程

## 查重与扩展点

- 既有实现：底座读写层 `src/server/pi/base-persona-store.ts`（`getBasePersona`/`updateBasePersona`）、写端点 `src/pages/[adminPath]/ajax/pi/base-persona.ts`（PATCH）、schema `piBasePersonaUpdateSchema`（`src/shared/Pi.ts`）、handler `updateBasePersonaHandler`（`agent-preset-handlers.ts`）——全部复用，不新建 store/schema。
- 读端点缺口：现底座读搭在 `GET /ajax/pi/agents` 的 `basePrompt` 字段（`listAgentPresetsHandler`）。拆页后 agents 页不再拉底座，新页需独立读 → **在既有 `ajax/pi/base-persona.ts` 补 `GET`**（读写同文件，路由与语义一一对应），handler 加 `getBasePersonaHandler`。
- 对应扩展点：加后台页面（新 `.astro` + Tab）+ 加 D1 迁移（注册侧栏节点行）+ 加 API 读端点（GET）。**加页面 ≠ 加权限码**——复用 agents 码，仅必做 `AdminPageGuards.ts` 登记。
- 权限判定（09 册 §3）：底座与 agent 预设同属配置域、授权边界一致（两码均只授 super_admin，ADR-0097），复用不引入新授权边界，符合「另一视图复用列表页码」惯例。方案 C（新增专属码）因 YAGNI 否决。

## 影响面

- 新增：`migrations/0224_data_pi_base_persona_page.sql`、`src/pages/[adminPath]/pi/base-persona/index.astro`、`src/components/admin/pi/PiBasePersonaTab.tsx`
- 修改：`src/pages/[adminPath]/ajax/pi/base-persona.ts`（补 GET）、`src/server/pi/agent-preset-handlers.ts`（补 `getBasePersonaHandler`）、`src/shared/AdminPageGuards.ts`（登记路由）、`src/shared/Constants.ts`（菜单码 `PI_BASE_PERSONA`）、`src/shared/i18n/zh-CN.ts` + `en.ts`（侧栏 `menu.item.pi_basepersona`、`pageTitle.piBasePersona`、`pageDocumentTitle.piBasePersona`、页内键）、`src/components/admin/pi/PiAgentsTab.tsx`（移除卡片 + 弹层 details + basePrompt state + AgentsResponse.basePrompt）
- 不动：`base-persona-store.ts`、`piBasePersonaUpdateSchema`、`registry.ts` 底座注入（运行时行为不变）
- API 规范：底座读写在 `ajax` 内部端点，不进公共 OpenAPI（同既有 PATCH 一致）
- D1 查询：迁移只 INSERT 1 行节点（`INSERT OR IGNORE` 可重放）；`getBasePersona` 是 `WHERE id='base'` 主键等值点查，走 PRIMARY KEY，扫描 1 行

## 上游隔离

- 新逻辑放新文件（`PiBasePersonaTab.tsx`、`pi/base-persona/index.astro`）；`PiAgentsTab.tsx` 只删不增；`agent-preset-handlers.ts` 只追加 `getBasePersonaHandler` 行级改动
- 架构决策：UI 归属调整，D1–D4 行为不变，不新开 ADR；本 plan 即设计文档，D5 的卡片归属由「agents 页内」改为「独立页」

## 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行为凑证据运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- 自验：编译层（tsc / eslint / i18n）在改动完成后跑，属本次明确要求的实现自验，非门禁。
- [ ] 写出对应测试（`admin-page-guards` 的 covers-every-guarded-page 会因新页自动核对；不新增断言文件）
- [ ] 迁移 0224 探针（node:sqlite 内存库）验证节点行插入 + 可重放

## 完成记录（做完后补，必须绑真实证据）

- 实际改动文件（本特性，9 个；i18n 两文件的 diff stat 叠加了其他在途线，本特性只占 basePersona 相关键）：
  - 新增 4：`migrations/0224_data_pi_base_persona_page.sql`、`src/pages/[adminPath]/pi/base-persona/index.astro`、`src/components/admin/pi/PiBasePersonaTab.tsx`、`docs/plan/2026-11-26-pi-base-persona-standalone-page.md`
  - 修改 5：`src/pages/[adminPath]/ajax/pi/base-persona.ts`（补 GET）、`src/server/pi/agent-preset-handlers.ts`（补 getBasePersonaHandler）、`src/shared/AdminPageGuards.ts`（登记 `pi/base-persona`）、`src/shared/Constants.ts`（菜单码 `PI_BASE_PERSONA`）、`src/shared/i18n/zh-CN.ts` + `en.ts`（迁 basePersona 键到独立 `pi.basePersona` 命名空间 + pageTitle/pageDocumentTitle/menu.item）、`src/components/admin/pi/PiAgentsTab.tsx`（移除卡片+弹层 details+state）、`tests/worker/admin-menu.test.ts`（侧栏全序断言补 PI_AGENTS + PI_BASE_PERSONA）
- 证据（编译层自验，非门禁）：
  - `yarn tsc --noEmit` 0 error
  - `yarn eslint`（8 个改动文件）0 告警
  - `yarn i18n:check` 3450 / 3450 passed
  - `yarn adr:check` 100 ADR files, 100 unique numbers（无悬空引用）
  - 迁移 0224 探针（node:sqlite 内存库）6 项 PASS：节点行插入 / 可重放行数=1 / path=`pi/base-persona` / entry_code=agents read / sort=11 排 agents(sort=10) 后 / icon=`settings` 已注册
- 结果：底座人设管理从 `pi/agents` 页迁出为第 11 个 Pi 子页 `pi/base-persona`，复用 `content:pi-agents:read|manage` 码不新增权限码；`PiAgentsTab` 底座卡片与弹层 details 全部移除，职责分离。
- 遗留：迁移 0224 与既有 0223 待 deploy 自动应用到远端 D1；本地实例库立即生效需用户单独 `d1 migrations apply`。测试只写不跑，门禁待用户手动触发。

## code-review 双轴复核 + 循环修复（2026-11-26）

对本特性改动跑 Standards + Spec 双轴审查（两个并行子代理）。

- **Standards 轴**：无硬违规。1 处 judgement call——`?? SYSTEM_PROMPT` 回落表达式在 `listAgentPresetsHandler`/`getBasePersonaHandler`/`installPiTools` 三处重复，判定为「单表达式、语义一致的最小重复，可接受」，未强改（抽 `resolveBasePersona` 属可选优化，非阻塞）。
- **Spec 轴**：10 条 plan 要求逐条落实，发现 1 处 scope creep——`listAgentPresetsHandler` 仍计算并返回 `basePrompt`，拆页后 `PiAgentsTab` 已删该字段消费、agents 列表不再需要底座，成**无人消费的死数据**，与 plan「职责分离」相悖。**已修复**：删 `listAgentPresetsHandler` 的 basePrompt 计算与返回，底座读统一收口到 `getBasePersonaHandler`；同步把测试 `pi-agent-preset.test.ts` 里 4 处 `list().basePrompt` 断言改指向 `getBasePersonaHandler`（回落语义断言不变，仅换消费入口），并修 `getBasePersonaHandler` 注释里对已删字段的 `@link` 引用。
- **修复后自验**（编译层，非门禁）：`tsc` 0 error、`eslint` 0 告警、`i18n` 3450/3450、`adr` 100 份、handler import 无未用残留（`getBasePersona`/`SYSTEM_PROMPT`/`listAgentPresets` 仍分别被 `getBasePersonaHandler`/注入/列表使用）。全仓无 `list().basePrompt` 残留消费方。
