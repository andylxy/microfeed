# Bug 修复设计：管理后台 3 个 console 错误（语言按钮 hydration + 动态卡片 CSP）

## 修复：管理后台首屏 console 报 3 个错误，语言按钮 aria-label hydration 不匹配、首页「最新动态」卡片被 CSP 拦截恒显示无动态

- **关联 bugsList 行**：2026-11-19 / 管理后台首屏 3 个 console 错误（见 `docs/bugs/bugsList.md`）
- **严重度**：影响
- **状态**：🟡 定位中（尚未实施；用户要求先记 todo、后续再处理）
- **待拍板**：新代理端点的权限守卫选 A（只依赖 middleware 登录态）还是 B（新增权限码三镜像 + ADR）。建议 A，理由见「修复方案」。

### 现象

用 Playwright MCP 登录 `probe-admin@local.test` 打开 `/admin/`，`browser_console_messages(level="error", all=true)` 返回 3 条：

1. `Warning: Prop aria-label did not match. Server: "Switch language" Client: "切换语言"`，调用栈 `button` → `Button` → `DropdownMenuTrigger`（`src/components/admin/AdminLanguageMenu.tsx`）。
2. `Connecting to 'https://www.microfeed.org/json/' violates the following Content Security Policy directive: "connect-src 'self'"`。
3. `Fetch API cannot load 'https://www.microfeed.org/json/'. Refused to connect to it because it violates ... "connect-src 'self'"`。

第 2、3 条是同一次失败 fetch 的两条记录。后果：首页「最新动态」卡片恒显示「暂无动态」，语言按钮首屏告警仅 console 无视觉异常。当前错误数 3，目标 0。

### 复现步骤

1. 本地 dev 服务已启动（`http://127.0.0.1:4321/` 返回 200），浏览器登录管理后台。
2. 打开 `/admin/` 首页，等待首屏 hydration 与 `WhatsNewApp.componentDidMount` 完成。
3. 打开 DevTools Console，过滤 error，观察到 3 条错误（如上）。

### 根因

**错误 1（hydration）**：`src/client/i18n.ts:54-60` 在模块顶层执行 `i18n.init({ lng: detectBrowserLanguage() })`。`detectBrowserLanguage()` 在 SSR 环境无 `window`/`document`/`localStorage`，全部 catch 后落到 `en`；浏览器侧 `src/components/admin/AdminLanguageScript.astro:32` 已把 `<html lang>` 设为 `zh-CN`，`storedAdminLanguage()` 读到 zh-CN。于是 `AdminLanguageMenu.tsx:46` 的 `<Button aria-label={t('languageMenu.switchLanguage')}>` 在 SSR 输出 `Switch language`、CSR 首帧输出 `切换语言`，React hydration 报属性不匹配。首屏只有这一处 SSR 可见的 `t()` prop，故只报它。

**错误 2/3（CSP）**：`src/components/admin/home/AdminHomeApp/component/WhatsNewApp/index.tsx:19,22` 在 `componentDidMount` 里 `fetch(OUR_BRAND.whatsnewEndpoint)` 直连 `https://www.microfeed.org/json/`（`src/shared/Constants.ts:177`）。`src/server/security-headers.ts:28` 的 `ADMIN_CSP` 含 `connect-src 'self'`（依据 `docs/novel-cms/adr/0047-admin-security-hardening-batch.md`），跨域请求被浏览器拦截。既有 `catch` 把失败归为 `fetchStatus:null` → 卡片显示「暂无动态」。

**可行性实测**：服务端直连 feed `curl https://www.microfeed.org/json/` → HTTP 200 / 141701 字节；带本机代理 `127.0.0.1:10808` 反而 exit 7 失败，说明 Worker 侧 fetch 不走该代理，同源代理方案可行。

### 修复方案

- **落点层级**：`src/components`（1 处属性）、`src/shared`（1 个 URL 方法）、`src/pages/[adminPath]/ajax`（新增 1 个端点）；`src/server/security-headers.ts` 与 ADR-0047 **不改**。
- **分层约束**：符合 AGENTS.md §3 三条铁律——新增端点在 `src/pages` 调用 server 侧能力；`src/shared` 只放中立 URL 工具；server 不 import client。
- **改动文件**：
  1. `src/components/admin/AdminLanguageMenu.tsx`：第 45–50 行 `<Button>` 增加 `suppressHydrationWarning`。
  2. `src/shared/StringUtils.ts`：第 625 行附近 `ADMIN_URLS` 增加 `ajaxWhatsNew()`，与 `ajaxAppAbout()` 同位置、同 `browserAdminPath()` 写法。
  3. 新增 `src/pages/[adminPath]/ajax/whats-new/index.ts`，导出 `GET`。
  4. `src/components/admin/home/AdminHomeApp/component/WhatsNewApp/index.tsx:19,22`：`endpoint` 改为同源 URL；第 22–29 行 state 逻辑不变。
  5. 文档：`docs/bugs/bugsList.md` 状态回写；本 plan「完成记录」补证据。

- **改法**：
  - 错误 1：依据 `src/components/ui/button.tsx:46-59` 的 `...props` 透传到 `ButtonPrimitive`，且 `@base-ui/react/button/Button.d.ts:16` 的 Props 继承 `React.ComponentPropsWithRef<'button'>`（含 React DOM 的 `suppressHydrationWarning`）。项目已有先例：`AdminAboutDialog.tsx:175`、`AllItemsApp/index.tsx:148`。不采用「让 SSR 也读 cookie 语言」，那要改 client 模块获取 request 上下文，跨层且成本远超一条属性警告。
  - 错误 2/3：新端点服务端 `fetch(OUR_BRAND.whatsnewEndpoint, { signal: AbortSignal.timeout(8000) })` → `response.json()` → 返回 `{ items: items.slice(0, 5) }`；超时/失败参照 `src/server/cloud-usage/CloudflareClient.ts:140-170` 归类为 504/502，fast-fail、不吞错、不 fallback。前端保留既有 `catch → fetchStatus:null → noNews` 行为。CSP 不放宽白名单，域数保持 0。
- **上游隔离**：改动均为行级插入或新文件，不覆盖上游既有实现。
- **D1 查询**：无表结构/迁移变化，不涉及查询。

**待拍板的权限守卫决策**：

- **事项**：是否给 `/admin/ajax/whats-new/` 加 RBAC 码。
- **原因**：`WhatsNewApp` 在首页对所有登录角色可见（无权限 prop）；`requireRbac` 会让 editor/readonly 拿到 403、卡片仍显示「无动态」，等于没修；新增权限码要动 `Constants.ts` + `rbac/seed.ts` + migration 三镜像并写 ADR。
- **过程**：
  - 选项 A：只依赖 `src/middleware.ts:527-570` 的 admin 登录守卫，不新增权限码。
  - 选项 B：新增 `system:whats-new:read` 三镜像 + ADR + 给卡片加可见性 prop。
- **建议**：选项 A。数据是公开品牌动态，保持与卡片可见性一致，不扩大授权面。

### 验证

- 不跑 `yarn test/typecheck/check`、不自行起 dev server；测试只写不跑，门禁仅由用户手动触发 `.microfeed-gate-subset`。
- [ ] 写出回归测试（不运行）：覆盖新端点返回 `{items:length<=5}` 与超时 504 分支。
- [ ] 用户手动触发门禁后贴真实输出。
- [ ] Playwright MCP 实测：`browser_console_messages(level="error", all=true)` 错误数 3 → 0，且无 `aria-label did not match` / `connect-src 'self'`。
- [ ] 接口探针：`GET /admin/ajax/whats-new/` 返回 200 且 `items.length <= 5`；`curl` 直连源 feed 仍 200 / 141701 字节作对照。
- 回归影响：若 hydration 警告未消失，说明 `suppressHydrationWarning` 未透传过 base-ui render 链，需单独排查该链，不改产品行为。

### 完成记录（修完补，必须绑真实证据）

- 实际改动文件：待实施后填。
- 证据（至少其一，禁止只写「已修」）：待实施后填。
- 结果：待实施后填。

> ⚠️ 状态标 🟢 已修 / ✅ 已验证前，上面「证据」必须有真实内容。没有证据 = 虚假报备，会被 `/process-log-audit` 抽查打回。
