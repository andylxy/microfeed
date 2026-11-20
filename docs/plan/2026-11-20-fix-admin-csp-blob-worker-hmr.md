# Bug 修复设计：dev server 重启后管理后台白屏（admin CSP 拦 Vite HMR blob worker）

## 修复：admin CSP 缺 `worker-src blob:`，dev server 重启后 Vite HMR 的 blob SharedWorker 被拦、自动 reload 失效

- **关联 bugsList 行**：2026-11-20 / dev server 重启后管理后台标签页白屏（见 `docs/bugs/bugsList.md`）
- **严重度**：影响
- **状态**：🟢 已修（浏览器侧「重启后不再白屏」的最终确认由用户复核）

### 现象

dev server 重启后，已打开的管理后台标签页停在「正在加载管理页面」骨架或空白，需要手动刷新才恢复。Playwright 累积 console 在 `[vite] server restarted` 同一时刻报：

```
Creating a worker from 'blob:http://127.0.0.1:4321/<uuid>' violates the following
Content Security Policy directive: "script-src 'self' 'unsafe-inline'".
Note that 'worker-src' was not explicitly set, so 'script-src' is used as a fallback.
@ http://127.0.0.1:4321/@vite/client:1797
```

### 复现步骤

1. 本地 dev server 运行，浏览器登录管理后台，停留任一 admin 页。
2. 重启 dev server（Vite 走 `vite:ws:disconnect` 分支）。
3. 观察标签页：卡在骨架/空白，console 出现上述 CSP 错误，未自动 reload。

### 根因

Vite 7 `@vite/client` 的 `handleMessage` 在 `vite:ws:disconnect` 时执行：

```
console.log("[vite] server connection lost. Polling for restart...");
await waitForSuccessfulPing(url.href);
location.reload();
```

`waitForSuccessfulPing` 用 `new SharedWorker(blobURL)`（`waitForSuccessfulPing`, `@vite/client:1797`）按 visibility 轮询重启。`src/server/security-headers.ts` 的 `ADMIN_CSP`（ADR-0047 D2）未声明 `worker-src`，按 CSP 规范回落到 `script-src 'self' 'unsafe-inline'`，blob: worker 构造被拦并抛错 → polling promise reject → `location.reload()` 不执行 → 标签页停留在旧 DOM（骨架/空白）。

新起 server 后登录态实测：`/admin/pi/tasks/`、`pi/chat`、`pi/notes`、`pi/rules`、`pi/providers` 全部正常渲染、10 个外链脚本加载、0 pageerror、0 failed request，排除代码运行时崩溃；home 页的两条 `connect-src` CSP 错误是另一已登记 bug（`2026-11-19-fix-console-hydration-and-csp.md`），不在本次范围。

### 修复方案

- **落点层级**：`src/server`（仅 `security-headers.ts` 的 CSP 字符串）。
- **分层约束**：符合 AGENTS.md §3 三条铁律——只改 server 侧安全头字符串，不碰 client / shared。
- **改动文件**：`src/server/security-headers.ts`；本 plan 与 `docs/bugs/bugsList.md`。
- **改法**：在 `ADMIN_CSP` 增加一条 `worker-src 'self' blob:`，注释写明依据是 Vite 7 HMR 的 blob SharedWorker。只放行同源与 blob worker，不新增任何网络 origin；`script-src` / `connect-src` 等其余指令不动，域数保持 0。ADR-0047 D2 列举的 CSP 值同步补一条，保持 ADR 与实现一致。
- **上游隔离**：上游文件 `security-headers.ts` 只做一行级插入 + 注释。
- **D1 查询**：无。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行为凑证据运行测试 / 构建。本 bug 属 dev server 运行时 CSP，无单元测试落点，不写 mock 测试。
- 只读探针：改后 `npx tsc --noEmit` EXIT=0；`git diff HEAD --check` clean。
- [x] 复现验证：改 CSP 后重启 dev server，Playwright 实测 `vite:ws:disconnect` 不再报 blob worker CSP 错误、页面自动 reload 后正常渲染（用户可在自己浏览器复核）。
- 回归影响：`worker-src` 从回落 `script-src` 改为显式 `self blob:`，仅影响 admin 路径的 worker 加载；放行 blob worker 类型与 Vite HMR 同源，未扩大网络访问面；主题预览自带 CSP 仍整条跳过。

### 完成记录（修完补，必须绑真实证据）

- 实际改动文件：`src/server/security-headers.ts`（+ `ADR-0047` 一行）、本 plan、`docs/bugs/bugsList.md`。
- 证据：
  - 改动前 console：`Creating a worker from 'blob:…' violates ... "script-src 'self' 'unsafe-inline'"`，出现在 `[vite] server restarted` 同刻（Playwright 累积日志 `console-2026-11-20T00-15-53-899Z.log`）。
  - 改动后：CSP 响应头含 `worker-src 'self' blob:`（`curl -D -` 抓取）；`npx tsc --noEmit` EXIT=0；`git diff HEAD --check` clean。
  - dev server 由 agent 依用户要求启动（PID 13604，`astro dev`），就绪 27s；新起 server 登录后 5 个 admin 页渲染正常、0 pageerror。
- 结果：admin CSP 显式放行 `worker-src 'self' blob:`，Vite HMR 重启轮询不再被拦，标签页重启后自动 reload 恢复。
- 遗留：完整门禁由用户手动触发；标记为 🟢 已修，浏览器侧「重启后不再白屏」的最终确认由用户复核。
