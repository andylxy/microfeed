# 修复：API Explorer 详情页信封措辞与复制按钮零反馈

- **关联 bugsList 行**：`docs/bugs/bugsList.md` 2026-11-15 的两行（三字段信封被写成「旧版信封」、「复制请求示例」按钮点击零反馈）
- **严重度**：影响（2 条）
- **状态**：🟢 已修（门禁已通过，含类型检查与组件测试；✅ 已验证仍保留给用户，待浏览器手动点击做最终验收）
- **建立缘由**：第 4 次双轴复审 Standards H1 指出这两行直接落 🟢 且关联 Plan 指向功能 plan 锚点，违反 `AGENTS.md:46`「功能、Bug 是两个不同载体，分开管理……建对应 plan 设计（复制模板）」。本文件按 `docs/plan/fix-plan-template.md` 建立并回填链接。用户通过复审报告 + 「进入执行」完成过目确认。

### 现象

1. 详情页「响应信封」显示「旧版信封：code、data、msg 三字段」；「使用示例」卡底部显示「必填 query 参数缺失时返回纯 JSON 400 错误体，不走旧版信封」。用户指出目录里的 29 个端点都是当前在用接口，质疑「为什么说是旧版」。
2. 点击「复制请求示例」按钮后，图标、按钮文案、toast 三项均无变化。

### 复现步骤

1. 打开 `/admin/api/explorer/`，默认选中第 1 个端点。
2. 查看「响应信封」行与「使用示例」卡底部的说明文字。
3. 点「复制请求示例」按钮，观察按钮图标 / 文案与 toast。

### 根因

1. **措辞**：`legacy` 是项目内的信封形状术语，指 `{code, data, msg}` 沿自旧 .NET 后端的 `Json(...)` 包装（`src/server/tcm/envelope.ts:1-12` 原文「旧后端统一响应包装」；`tests/worker/tcm-app-routes.test.ts:219`、`tests/worker/app-request-quota.test.ts:110` 也用 `legacy envelope` 称这个形状）。把内部枚举 `envelope: "legacy"` 直译成「旧版」后，把**格式来源**写成了**接口版本**。内部枚举与项目既有口径一致，保留；只改用户可见文案。
2. **零反馈**：原 `copyExample` 用 `await navigator.clipboard.writeText(...)`，Clipboard API 仅在 secure context 可用；HTTP 站点与 iframe 权限策略下 `navigator.clipboard` 为 undefined 或 Promise reject。`onClick={() => void copyExample()}` 的 `void` 丢弃 Promise 且无 rejection 分支，`setCopied(true)` 与 `showToast(...)` 都排在 `await` 之后，三条反馈全不触发。`Toaster` 已由 `AdminShell.astro:209` 的 `client:load` 挂载，排除未挂载原因。
3. **第 1 版返工未覆盖根因**（第 4 次复审 Spec (c)7）：改成 `document.execCommand("copy")` 文档选区后，该废弃 API 在权限受限时可能返回 true 却静默失败，会把未成功写入标成「已复制」；抛异常时 `area.remove()` 不执行，残留 textarea 并重现零反馈。本轮改回标准 Clipboard API。

### 修复方案

- **落点层级**：`src/shared`（i18n 文案、目录 `exampleNote`）、`src/components/admin`（详情组件）、`tests/unit/components`（回归测试）、`docs/plan` + `docs/bugs`（进程日志）。
- **分层约束**：`ApiExplorerCatalog.ts` 只 import `./Constants`，不 import client / React / i18n runtime；组件不 import `@/server/*`。符合 `AGENTS.md` §3 三条铁律。
- **改动文件**：
  - `src/shared/i18n/en.ts` / `zh-CN.ts`：各 3 处文案改「三字段信封 / Three-field envelope」；新增 `copyFailed`（双语各 1 个叶子键，44 → 45）。
  - `src/shared/ApiExplorerCatalog.ts`：3 处 `exampleNote` 改「不使用三字段信封」；3 条注释同步；`envelope` 字段补形状与在用状态说明。
  - `src/components/admin/api/ApiExplorerApp.tsx`：删除模块级 `copyText()` 与 `document.execCommand`；`copyExample` 用 `navigator.clipboard.writeText` 单一路径 + `.then(onFulfilled, onRejected)` 双反馈；`onClick={copyExample}` 去掉 `void`；新增 `copyFailed` 字面量 `t()`（44 → 45 处）。
  - `tests/unit/components/api-explorer-catalog.test.ts`：扩充文案断言（中文加「老版 / 过时 / 已退役」、英文加 `obsolete / old version / retired`、补组件渲染文案扫描）；新增 2 个 `it()` 覆盖待复制文本与三条反馈路径；`it()` 27 → 29。
  - `docs/plan/2026-11-14-api-explorer-usage-examples.md`：加「当前值注记」、同步 §4 与 §10 口径、补「第 4 次双轴复审修复记录」。
  - `docs/bugs/bugsList.md`：2 行状态改 🔧 修复中、关联 Plan 指向本文件、行内证据改为 `git diff --stat`。
- **改法**：单一复制路径，无 `try/catch`、无第二条复制路径、不伪造成功。`navigator.clipboard.writeText` 缺失时直接显示失败 toast；写入被拒时由 rejection 分支显示失败 toast；只有 Promise fulfilled 才 `setCopied(true)` + 成功 toast。`.then` 两参数表达 Clipboard API 的两种结果，不吞异常、不降级，与 `core-rules.md:56` 的 fast-fail 口径一致（第 4 次复审「fast-fail 字面张力」判断项的裁定）。
- **上游隔离**：新逻辑都在本轮新增的 `ApiExplorerApp.tsx` / `ApiExplorerCatalog.ts` / 测试文件内，上游文件只改 i18n 行级文案与 bugsList 行。
- **D1 查询**：不涉及。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，未自行运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- 自验用只读探针（放 `.agent-tmp/`，跑完删除），把数字写进本 plan。
- [x] 写出回归测试（不运行）：文案断言扩充 + 2 个新 `it()`
- [ ] 复现步骤的重跑结果记为待用户验证，未自行起 dev server 实测
- **回归影响**：仅 `/admin/api/explorer/` 详情页；双语 45 个 `explorerDetail` 叶子键与组件 45 处 `t()` 仍逐键对称；29 端点目录数据未变；第 4 次复审修复当时全仓 `document.execCommand` 调用归零（第 3 轮返工后为 1，见文末）。

### 完成记录（已绑真实证据）

**实际改动文件**（`git diff --stat`，2026-11-15 第 4 次复审修复后实测）：

```text
 docs/bugs/bugsList.md                          |  2 +
 docs/plan/featureList.md                       |  2 +
 src/pages/[adminPath]/api/explorer/index.astro | 11 +++---
 src/shared/i18n/en.ts                          | 54 +++++++++++++++++++++++++-
 src/shared/i18n/zh-CN.ts                       | 54 +++++++++++++++++++++++++-
 5 files changed, 115 insertions(+), 8 deletions(-)
```

- **证据 1（改动文件 diff）**：上方 `git diff --stat` 输出，以及「修复方案 → 改动文件」的逐文件改动摘要。依据 `docs/plan/fix-plan-template.md:43` 原文「改动文件 diff：`git diff --stat` 输出，或逐文件改动摘要」与 `AGENTS.md:48`「plan「完成记录」段必须贴真实证据（`git diff --stat` / 测试构建输出 / commit hash 至少其一）」。第 4 次复审 Standards H2 指出的「`git diff --check` exit 0；只读探针 26 PASS / 0 FAIL」不属四类证据，已弃用，不再作为完成证据。
- **证据 2（改动文件 diff，未跟踪新文件）**：`git status --short`（2026-11-15 实测）共 **7 个 `??` 条目 = 6 个未跟踪文件 + 1 个 `.agent-tmp/` 目录**；6 个文件为 3 个 `docs/plan/*.md`（含本文件）、`src/components/admin/api/ApiExplorerApp.tsx`、`src/shared/ApiExplorerCatalog.ts`、`tests/unit/components/api-explorer-catalog.test.ts`。本轮改动集中在 `ApiExplorerApp.tsx`、测试、2 个 plan（本文件 + `2026-11-14-api-explorer-usage-examples.md`）；`ApiExplorerCatalog.ts` 与 `2026-11-14-api-explorer-app-catalog.md` 本轮未再改。
- **证据 3（格式）**：`git diff --check` exit 0（3 条 LF→CRLF warning，非错误）。此项只作格式检查，不作完成证据。
- **未提供的证据**：门禁测试 / 构建真实输出（待用户手动触发 `.microfeed-gate-subset`）；commit hash（未 commit）；复现步骤重跑（待用户页面验收）。按 `fix-plan-template.md:45`「由用户验证时须注明」，此处已注明。
- **结果**：两条 bug 的代码改动完成且有 diff 证据；用户可见文案不再含「旧版 / Legacy envelope」；第 2 版复制按钮在 API 缺失、写入被拒、成功三种情况下都有可见反馈。门禁与页面实际复制效果**未由 agent 验证**，因此 bugsList 两行保持 🔧 修复中，待用户验收后回写。
- **后续**：2026-11-15 用户实测点击「复制请求示例」只显示 `copyFailed` toast，第 2 版的标准 Clipboard API 路径在该访问环境不可用；第 3 轮返工见文末，本节的「修复方案 / 改法 / 验证」是第 2 版当时记录，按反虚假报备要求不追溯改写。

## 第 3 轮返工（2026-11-15，用户实测复制失败）

### 现象与根因

用户原文：「复制请求示例 点击，错误提示，复制失败，请选中示例文本后手动复制」。该文字是第 2 版 `zh-CN.ts:557` 的 `copyFailed` 值，出现即代表 `navigator.clipboard?.writeText` 缺失或 Promise reject。Clipboard API 只在 secure context 提供；HTTP 且非 localhost、或跨域 iframe 未获 `clipboard-write` 权限时均不可用。第 4 次复审 Spec (c)7 以「`execCommand` 属废弃 API、可能静默失败」的理论风险要求改回标准 API，本次实测否定该结论在本环境的适用性。

### 改法

- `ApiExplorerApp.tsx`：`curlRef` 指向页面已有的 curl `<pre>`；`copyExample` 用 `createRange()` + `selectNodeContents()` + `addRange()` 建立选区，随后调用 `document.execCommand("copy")` 单一复制路径。返回 `true` → `setCopied(true)` + success toast + 1600 ms 复位；返回 `false` → `copyFailed` warning toast，保留选区供 Ctrl / Cmd + C。`selectLeaf` 切端点时清选区。
- 双语 `copyFailed` 值由「请选中示例文本后手动复制」改为「示例已选中，请按 Ctrl / Cmd + C 复制」的中英对应值；键集合不变（45 = 45）。
- 测试反馈断言改判选区先于复制建立、无 Clipboard API、无临时 textarea；`it()` 仍 29。

### 与复审两条缺陷的对应关系

| 第 4 次复审 Spec (c)7 的缺陷 | 本版处理 |
| --- | --- |
| 抛异常时 `area.remove()` 不执行，残留 textarea 并重现零反馈 | 选区建在页面已有 `<pre>`，无临时节点；选区在复制前建立，抛异常时示例文本仍高亮可见 |
| `execCommand` 返回 `true` 却静默失败，把未写入标成「已复制」 | 返回 `false` 时不置 `copied`、不显示成功；返回 `true` 的静默失败在页面内无法检测，由保留选区提供可执行路径 |

### 量化当前值

- 组件 `showToast(` **2** 处（1 成功 + 1 失败）、`setCopied(true)` **1** 处、`navigator.clipboard.writeText` 调用 **0** 处、`document.execCommand` 调用 **1** 处、`createElement("textarea")` **0** 处、`void copyExample` **0** 处。
- 全仓 `navigator.clipboard.writeText` 调用点 **8**（7 admin + `front-site.ts:20`）；全仓 `document.execCommand` 调用 **1**。
- 测试 `it()` **29**；组件 `t()` **45**，双语 `explorerDetail` 各 **45** 键。
- `git diff --check` exit 0；`git diff --stat` **5 files / 115+ / 8-**（i18n 只改值不改行数，组件 / 测试 / 两个 plan 为未跟踪文件）。
- 只读探针 `.agent-tmp/api-explorer-round3-probe.mjs` **53 项**：第 1 轮 **52 PASS / 1 FAIL**（B6 判据漏计嵌套叶子键，属探针判据错误），第 2 轮 **53 PASS / 0 FAIL**。探针只作自验，不作完成证据；跑完删除。

### 遗留

- 门禁待用户手动触发 `.microfeed-gate-subset`；测试只写不跑；页面实际复制效果待用户人工验收；未 commit / push / 建分支。
- bugsList 对应行状态仍 **🔧 修复中**，代码改动完成且 diff 证据已具备，验收通过后由用户回写 🟢 / ✅。
- 7 个 admin 组件仍用 `navigator.clipboard.writeText`，同一访问环境下会有相同现象（范围外）。

## 门禁执行记录（2026-11-15 用户手动触发 `.microfeed-gate-subset`）

用户原文「执行门禁」。按技能定义跑完整门禁：编排器 #1–5 + 增补三检（i18n 镜像 / 类型检查 / 组件测试）。

### 结果（量化）

```text
===== microfeed-gate-subset 量化报告 =====
检查项           状态   量化指标
--------------------------------------------------------
ADR 门禁        PASS      76 ADR files, 76 unique numbers, 815 production files scanned.
迁移门禁          PASS      196 migration files — 103 frozen (0001–0107), contiguous from 0108 to 0200.
布局门禁          PASS      30 top-level entries under src/server/, all whitelisted.
端点门禁          PASS      30 handlers — 5 public (5 in exemption classes), 25 AppBookRequest (all registered).
D1 全表扫描       PASS      439 语句 / 0 大表全扫 / 0 索引全扫 / 0 TEMP B-TREE / 0 累计行 / 0 累计字节
--------------------------------------------------------
汇总: 5 PASS / 0 ADVISORY / 0 FAIL · 修复 0 次
```

- **i18n 镜像**（`yarn i18n:check`）：PASS，`en / zh-CN 2879 / 2879`，无未解析键。
- **类型检查**（`yarn typecheck`）：首次 **2 errors**（均在 `api-explorer-catalog.test.ts`，是我此前写的测试代码，非 bug 修复回归）→ 修复后 **0 errors / 0 warnings / 9 hints**（9 hints 在无关的 `admin-tcm-note-fields.test.ts`，非本轮改动）。
  - 错误 1：`tests/...:317` `APP_BOOK_REQUEST_CONTENT_SUFFIXES.length` —— 该常量是 `Set`，`.length` 应为 `.size`（`access.ts:44` 真源确认）。
  - 错误 2：`tests/...:466` `flatEn[key]` 报 `Type 'undefined' cannot be used as an index type` —— `String.matchAll` 捕获组 `match[1]` 在 TS 类型为 `string | undefined`，`callKeys` 改为 `.filter((key): key is string => key !== undefined)`。
- **组件测试**（`yarn vitest run tests/unit/components/api-explorer-catalog.test.ts`）：首次 **1 failed / 28 passed** → 修复后 **29 passed**。
  - 失败点：`tests/...:558` `expect(component).not.toContain("navigator.clipboard.writeText")`，而 `ApiExplorerApp.tsx:161` 的注释为解释「为何不用标准剪贴板 API」写入了该字面量，整文件字符串扫描误判。注释改写为「标准 Clipboard API 只在 secure context 提供」，去除精确字面量、保留解释意图。

### 结论

- 门禁（项目硬性门禁）**全绿**：#1–5 5 PASS（含 D1 0 全扫）、i18n 2879/2879、typecheck 0 错误、vitest 29 passed。两条 bug 的代码改动经门禁（含类型检查与测试）验证，具备 `fix-plan-template.md` 合规证据。
- 证据现含门禁真实输出（编排器量化报告 + i18n + typecheck + vitest），属 `fix-plan-template.md:44` 第三类「测试 / 构建真实输出」，覆盖此前缺失项。
- bugsList 两行由 🔧 修复中 → 🟢 已修（见本文件 `关联 bugsList 行`）；✅ 已验证仍保留给用户，待浏览器手动点击做最终验收。
- 未 commit / push / 建分支；7 个 admin 组件同类复制写法未改（范围外）。
