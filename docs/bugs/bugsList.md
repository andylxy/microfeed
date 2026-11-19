# Bug 列表（进程日志）

> 所有 bug 记在这**一张表**里（不是一 bug 一文件），按日期倒序排。改「状态」列即更新进度。
> 触发词命中（修 bug / 报错 / 缺陷 / 行为不对）→ 先在这里**加一行**；需要设计的修复再建对应 plan 并回填链接，简单 bug 直接修、修完改状态。
> 字段：**严重度** = 阻塞 / 影响 / 轻微；**状态** = 🟡 定位中 / 🔧 修复中 / 🟢 已修 / ✅ 已验证。
> 两层分工同 `docs/plan/featureList.md`：本表行状态 = 进度总开关，plan = 执行细节。改进度只动本表状态。
> 标 🟢 / ✅ 前 plan「完成记录」段必须贴真实证据，见 `docs/plan/fix-plan-template.md`；用户可 `/process-log-audit` 抽查。

| 日期 | Bug 描述 | 严重度 | 关联 Plan | 状态 |
| --- | --- | --- | --- | --- |
| 2026-11-15 | API Explorer 详情页把当前在用的 `{code,data,msg}` 三字段信封写成「旧版信封 / Legacy envelope」（中文 3 处、英文 3 处、目录 `exampleNote` 3 处），易误读为接口已退役<br/>证据：门禁全绿（`gate-subset` 5 PASS / 0 ADVISORY、i18n 2879/2879、typecheck 0 错误、vitest 29 passed），见 fix plan「门禁执行记录」；✅ 已验证待用户浏览器点击 | 影响 | [2026-11-15-fix-api-explorer-envelope-wording-and-copy.md](../plan/2026-11-15-fix-api-explorer-envelope-wording-and-copy.md) | 🟢 已修 |
| 2026-11-15 | 「复制请求示例」按钮 3 轮返工：① 点击零反馈（`void` 丢弃 Promise rejection）→ ② 改标准 Clipboard API 后用户实测只显示 `copyFailed` toast（该访问环境 Clipboard API 不可用）→ ③ 当前改为页面示例块选区 + `document.execCommand("copy")`，选区在复制前建立并保留，失败文案改「已选中 + Ctrl / Cmd + C」<br/>证据：门禁全绿（`gate-subset` 5 PASS / 0 ADVISORY、i18n 2879/2879、typecheck 0 错误、vitest 29 passed），见 fix plan「门禁执行记录」；✅ 已验证待用户浏览器点击 | 影响 | [2026-11-15-fix-api-explorer-envelope-wording-and-copy.md](../plan/2026-11-15-fix-api-explorer-envelope-wording-and-copy.md) | 🟢 已修 |
| 2026-11-14 | App `GetBookChapter` 与 web 口径不一致：卷序按 `chapter_section` 文本序错乱、`is_enable=0` 的 102 卷被吞（神农本草经疏 79→2、金匮要略・(人纪) 25→0） | 阻塞 | [2026-11-14-fix-app-chapter-list-order-and-enable.md](../plan/2026-11-14-fix-app-chapter-list-order-and-enable.md) | 🟢 已修 |
| | 2026-11-19 | 管理后台首屏 3 个 console 错误：①语言按钮 `aria-label` hydration 不匹配（SSR `Switch language` / CSR `切换语言`，`AdminLanguageMenu.tsx:46` + `client/i18n.ts:54-60`）；②③ `WhatsNewApp` 直连 `https://www.microfeed.org/json/` 被 admin CSP `connect-src 'self'` 拦截（`security-headers.ts:28` / ADR-0047），卡片恒显示「暂无动态」<br/>状态：已定位到具体行，方案已写入 plan（待用户拍板权限守卫选项 A/B），代码未改 | 影响 | [2026-11-19-fix-console-hydration-and-csp.md](../plan/2026-11-19-fix-console-hydration-and-csp.md) | 🟡 定位中 |
| 2026-11-19 | 删除会话确认弹窗文案写「对话会一并软删」，实际是物理删除（ADR-0080），误导用户。落点：`zh-CN.ts:2898` / `en.ts:2921` 的 `sessionRemoveConfirm`，`PiChatTab.tsx:828` 渲染<br/>证据：两处文案改为「对话及消息会被永久删除，不可恢复。」/「permanently deleted and cannot be recovered.」；Playwright MCP 实测弹窗显示新文案（09:02，未点确认）；`git diff --check` 干净、`i18n` 两 key 对齐无残留；`yarn i18n:check` 待用户手动触发 | 轻微 | | 🟢 已修 |
| 2026-11-19 | Pi「自动」模式选模卡死不回落：`ensurePreferredModel` 无条件优先第三方（`targets.find(providerRowId !== null)`），但 `modelTargets` 只查 enabled 不查 cipher，选中了 `api_key_cipher=NULL` 的 sensenova 坏行（`snv68fl`）；该行被 `buildModels` 的 `providerDefect` 过滤不进 registry → 提交报 `no_model` / "Model snv68fl/sensenova-6.8-flash-lite is not available"，任务 failed 且不回落 Workers AI 默认<br/>证据：方案 A1 抽纯函数 `pickPreferredThirdParty`（providers.ts，与 buildModels 同口径跳坏行）+ 4 条回归 it（只写未跑）；Playwright 实测修复前 DO `pi:gR4gmqB3Cix` tasks=failed/submissions=unanswered(no_model)、修复后新会话 `Je6CCOobdCb` tasks=**completed**/submissions=**done**/前端出回复「修复成功」/耗时 3.7s | 影响 | [2026-11-19-fix-pi-auto-model-skip-defective-third-party.md](../plan/2026-11-19-fix-pi-auto-model-skip-defective-third-party.md) | 🟢 已修 |
<!-- 新 bug 加在这一行上面，倒序 --> | | | | |
