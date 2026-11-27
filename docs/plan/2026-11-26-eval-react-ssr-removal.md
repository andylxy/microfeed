# 评估：React SSR 是否还有使用方、能否移除（根治「Invalid hook call」类问题）

## 评估：能否移除 React 的 SSR 能力（根治「Invalid hook call」类问题）

- **关联 bugsList 行**：2026-11-26 `Invalid hook call` + `Cannot read properties of null (reading 'useState')`（`Toaster` @ `sonner.tsx:19`）；同类前案 2026-11-19 `AdminLanguageMenu` hydration 不匹配
- **严重度**：影响
- **状态**：📋 评估完成，**建议不整体移除**，改为加防复发门禁（待用户拍板）

### 一问：还有组件在使用 SSR 吗

分两个层面，结论完全不同：

| 概念 | 是否在用 | 用量 | 能否移除 |
| --- | --- | --- | --- |
| **React SSR**（`react-dom/server` 渲染 React 组件成 HTML） | **否** | 64 个 `client:only` 岛屿，**0 个**走 SSR | 可作为目标，但有代价 |
| **Astro SSR**（`.astro` frontmatter 里跑 server 代码出 HTML） | **是，重度** | `output: "server"`，3 个页面在 frontmatter 直连 `@/server/` + `cloudflare:workers`；侧栏/权限/feedContent 全在 SSR 期算 | **不能**，这是全站架构 |

实测证据：取 `/admin/pi/tools/` 的 SSR HTML，逐个岛屿看 SSR 内容长度——

```
[跳过SSR] /@id/@/components/admin/AdminSidebar          inner_len=0
[跳过SSR] /@id/@/components/admin/AdminMobileNavigation inner_len=0
[跳过SSR] /@id/@/components/admin/AdminHeaderActions    inner_len=0
[SSR渲染 ] /@id/@/components/admin/pi/PiToolsTab        inner_len=4790  ← 是 <template> 里的静态骨架屏，非 React 输出
[跳过SSR] /@id/@/components/ui/sonner                   inner_len=0
```

即：**React SSR 当前零使用**，整站 React 组件全部走 `client:only`（纯客户端）。而 4790 字节的骨架屏来自 `.astro` 组件 `AdminPageFallback` 塞进 `slot="fallback"`，是 Astro 侧静态 HTML，与 React 渲染器无关。

全站指令统计：

| 指令 | 次数 |
| --- | --- |
| `client:only` | 64（61 个文件） |
| `client:load` | **0**（唯一匹配是注释文字） |
| `client:idle` / `client:visible` / `client:media` | 0 |

### 二问：能否把它移除掉

**结论：不能移除「React 的 SSR 能力」，因为它是框架内部的耦合，不是可开关的功能。**

#### 为什么不能

`@astrojs/react` 同时提供两件事，无法只留其一：

- `dist/client.js` → `createRoot` / `hydrateRoot`，64 个 `client:only` 岛屿**必需**
- `dist/server.js` → 第 3 行顶层 `import ReactDOM from "react-dom/server"`，这是「SSR 能力」的来源

Astro 加载渲染器不看页面里有没有 `client:load`——只要 `integrations: [react()]` 在，渲染器就注册，`server.js` 就被 Vite 依赖发现扫进 `.vite/deps_ssr/`。所以「没用 SSR」不等于「能移除 SSR」。

#### 试过的根治路径：关闭 server 环境依赖发现

`astro.config.ts` 里给非 client 环境加 `optimizeDeps.noDiscovery: true`，本意是让 cloudflare adapter 的 `!noDiscovery` 注入失效、同时让 `@astrojs/react` 的 `noDiscovery === false` 判断不成立。

**实测失败**：dev 起不来，worker 运行时抛 `module is not defined`（`workers/runner-worker/index.js:107`）。原因是一批依赖必须经 Vite 预打包做 CJS→ESM 互操作，关掉依赖发现就缺 `module` 定义。配置已完整回滚（`diff` 与备份一致，`git diff` 无改动）。

#### 其他路径的量化对比

| 方案 | 改动量 | 能根治吗 | 代价 | 风险 |
| --- | --- | --- | --- | --- |
| **A. 移除 `@astrojs/react` 集成** | 删 1 行配置 + 1 个依赖；需重写 64 个岛屿（61 文件） | 是 | 全部后台 UI 换实现 | **不可行**——64 个岛屿全靠它的 `createRoot`，等于重写前端 |
| **B. `noDiscovery: true` 关掉 SSR 预打包** | 1 行配置 | 是 | 已实测 | **不可行**——`module is not defined`，dev 起不来 |
| **C. 保持 `client:only` 纪律 + 加门禁**（建议） | 1 个新脚本 + 接入 `gate-subset` | 是（纪律层面） | 零运行时成本 | 低 |
| **D. 什么都不做** | 0 | 否 | 0 | 同类问题会再来第 3 次 |

**方案 C 的量化收益**：react 系在 `deps_ssr`（1842 文件 / 45MB / 860 条目）里只占 **1MB（约 2%）**——`react.js` 63KB、`react-dom_server.js` 345KB、`react-jsx-runtime` 29KB。为省这 2% 去动 64 个岛屿的渲染方式，投入产出比不成立。真正的价值不在省体积，而在**切断出错路径**。

### 建议

**采纳方案 C：保留 `client:only` 纪律 + 新增门禁脚本**，理由与代价如下。

**理由**：
1. React SSR 零使用这个状态本身是对的（后台是纯 SPA），要守住它，而不是删掉渲染器。删渲染器等于连客户端渲染一起废掉。
2. 已经出了两次同类问题（2026-11-19 hydration 不匹配、2026-11-26 双实例崩溃），两次都是「React 组件被 SSR 预渲染」这一个根因。靠人记纪律会来第三次，靠门禁才会停。
3. 门禁成本极低：一个扫描脚本 + 一行 `gate-subset` 配置，零运行时开销。

**代价与局限（如实写明）**：
- 门禁只能拦住**新增**的 `client:load` / 无指令 `.tsx` 用法，拦不住框架升级本身引入的双实例问题（比如 Vite 改了依赖发现策略）。它是纪律护栏，不是运行时保险。
- `deps_ssr` 里那 1MB react 仍在，每次冷启动仍会被打包一次。要彻底消除只能等上游（`@astrojs/react` 支持按需注册渲染器）或换渲染方案。

**门禁具体做法**（若采纳）：
- 新增 `scripts/check-react-ssr-guard.ts`：扫 `src/**/*.astro`，找出「从 `.tsx` 导入却在模板里没有 `client:` 指令」的组件用法，或用了 `client:load|idle|visible|media` 的，一律 FAIL 并输出文件:行。
- 接入 `scripts/gate-subset.ts` 的 `CHECKS` 数组，与现有 5 个硬门禁同级。
- 排除项：`.astro` 组件（走 Astro 渲染，与 React 无关）、注释内文字。

### 附：这次修复的边界

已修的 3 个组件（`AdminShell.astro` 的 `Toaster`、`AdminLoginShell.astro` 的 `AdminThemeMenu` / `AdminLanguageMenu`）解决了**当前**的出错点，全站现已 0 个 `.tsx` 组件走 SSR 路径。但它们只堵住已知的三处，无法阻止以后有人新写 `client:load`——这正是方案 C 要补的口子。

---

## 附二：git 历史追溯——两个 SSR 是谁、哪个后来

### 结论先行

| | 引入时间 | 引入者 | 性质 |
| --- | --- | --- | --- |
| **Astro SSR**（`output: "server"`） | **2026-07-29** | `b8d93f6` Init commit for modernizing this project | 框架地基，重写自 webpack |
| **React SSR**（`client:load` 走 `react-dom/server`） | **同批，且从一开始就在用** | `b8d93f6` 配置 + 首次 `client:load` 用法 | 框架能力，**不是后来手动引入的** |

两个都不是"后来引入"的独立功能，而是 **`b8d93f6` 一次架构重写的同一个产物**：换成 Astro 就带来了 `output: "server"`，同时 `integrations: [react()]` 让 React 具备 SSR 能力。前者是必需的，后者是随附的。

### 时间线

```
4dc8029  webpack + React（webpack.config.js / client-src / edge-src）
   ↓
b8d93f6  2026-07-29  Init commit for modernizing this project
         ← 整体重写为 Astro：output: "server" + integrations: [react()]
         ← 初始 9 处岛屿指令，全部是 client:load
   ↓
50db666  2026-08-03  refactor: redesign the admin dashboard
         ← client:load 从 2 处扩到 8 处（AdminShell / AdminTopBar / AdminLoginShell 等）
         ← Toaster（sonner）首次登场，就是 client:load
```

### 关键：React SSR 的实际用量是「被逐步移除」的，不是「被引入」的

`main` 与当前分支的对比很说明问题：

| 分支 | `client:load` | `client:only` |
| --- | --- | --- |
| `main` | **14** | 23 |
| 当前 HEAD | **0**（唯一匹配是注释文字） | 67 |

那个把 React SSR 逐步挤掉的提交是 **`4913a88`（2026-09-15，Localize remaining admin modules…，本分支独有、未进 main）**——它把 5 个 `AdminSidebar` 类组件从 `client:load` 改成 `client:only="react"`。

**但它漏了 `Toaster`**：同一次提交里 `AdminShell.astro:265` 仍是 `client:load`。这条漏网之鱼一直留到 2026-11-26（今天）才被修掉。同理 `AdminLoginShell.astro:28` 的 `AdminThemeMenu` 也是 `client:load`，今天一并修了。

所以"这个问题出现了多次"的真实成因是：**2026-09-15 那次迁移是人工逐处改、没有门禁兜底，改漏了 3 处**。这正好印证方案 C 的必要性——如果有门禁脚本，`4913a88` 漏掉的那 3 处当时就会被拦下。

### main 分支当前的 `client:load` 分布（14 处 / 8 文件）

```
src/layouts/AdminShell.astro                        6 处（含 Toaster + 5 个 sidebar）
src/components/admin/AdminTopBar.astro              2 处
src/pages/[adminPath]/site-files/new/index.astro    1 处
src/pages/[adminPath]/site-files/[siteFileId]/…     1 处
src/pages/[adminPath]/login/set_password/index.astro 1 处
src/pages/[adminPath]/login/index.astro             1 处
src/pages/[adminPath]/api/oauth/consent/index.astro 1 处
src/layouts/AdminLoginShell.astro                   1 处
```

**注意**：`main` 上还有 14 处 `client:load` 未迁移——那是 `4913a88` 之后、当前分支之前的旧状态。**当前分支已全部清零**（逐个核对：`AdminTopBar` 2→2 个 `client:only`、6 个页面各 1→1、`AdminShell` 6→2、`AdminLoginShell` 1→2 并对齐）。`AdminApiSidebar` / `AdminWebhookSidebar` / `AdminSettingsSidebar` 三个组件在当前分支已随功能下线整体删除（0 处引用）。

所以两个分支的差异本质是：**`main` = 迁移做了一半的状态**（14 处 `client:load` 残留），**当前分支 = 迁移完成状态**（0 处）。这也是为什么这个 bug 在新分支上更容易暴露——老分支大量组件走 SSR，双实例问题被更多路径触发；新分支只剩 `Toaster` 一个漏网点，出问题反而更集中、更易定位。
