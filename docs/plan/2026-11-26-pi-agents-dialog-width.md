## 功能：Pi agent 新建 / 编辑弹层宽度按视口 70%

- **状态**：已完成
- **日期**：2026-11-26

### 落点

- 层级：`src/components/admin/pi/PiAgentsTab.tsx`（后台 React 岛屿，`client:only`）
- 分层约束：纯样式改动，只碰 class 字符串，不跨层、不引入 server 依赖

### 查重与扩展点

- 既有实现：`AdminDialog` 已有 `contentClassName` 覆盖通道（`src/components/admin/shared/AdminDialog/index.tsx:22`），与默认值走 `cn` 合并，后传同类 class 覆盖默认。**不需要改 `AdminDialog` 本身**——改共享壳会牵动全部弹层使用方。
- 既有范式：`BookChapterApp.tsx:99`、`FangYaoApp.tsx:91` 已用同一套 `w-[70vw] max-w-[70vw] sm:max-w-[70vw] lg:max-w-[70vw]`，本项目对「按视口比例定宽的弹层」已有既定写法。
- 扩展点：不新增页面、端点、权限码、迁移。

### 影响面

- 改 1 个文件：`src/components/admin/pi/PiAgentsTab.tsx`
- 该页唯一弹层（新建 / 编辑共用），无其他弹层牵连
- 不改 `AdminDialog` / `DialogContent`，其余后台弹层宽度一律不变

### 上游隔离

- `AdminDialog` 零改动：默认尺寸仍是 `sm:max-w-lg lg:max-w-xl`，其他调用方行为不变
- 上游 `origin=andylxy/microfeed` 文件零改动（`AdminDialog` 与 `PiAgentsTab` 均为本项目自有）

### 精确改动规范

1. 新增文件级常量 `AGENT_DIALOG_CONTENT_CLASS`，值：
   ```
   flex max-h-[calc(100vh-2rem)] w-[70vw] max-w-[70vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[70vw] lg:max-w-[70vw]
   ```
2. 弹层处由内联字符串改为 `contentClassName={AGENT_DIALOG_CONTENT_CLASS}`。

**为什么三档断点都要写**：`AdminDialog` 默认带 `sm:max-w-lg lg:max-w-xl`，而 tailwind-merge 只去重「同断点」的同类 class。只给基线 `max-w-[70vw]` 会被 `lg:max-w-xl` 盖掉、退回固定宽度。`sm:` / `lg:` 必须一起给。

### 完成记录

**① `tailwind-merge` 合并实测**（用项目内 `tailwind-merge` + `clsx`，输入为 `DialogContent` 基础类 + `AdminDialog` 默认类 + 本次调用类）：

合并结果（逐 class 完整列出，实测 `cn(BASE, DEFAULT, CALLER)` 输出）：
```
fixed top-1/2 left-1/2 z-50 -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-card)]
bg-popover text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/10
duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95
data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95
flex max-h-[calc(100vh-2rem)] w-[70vw] max-w-[70vw] flex-col gap-0 overflow-hidden p-0
sm:max-w-[70vw] lg:max-w-[70vw]
```

逐项断言（脚本 10 项全 PASS；下表合并为 7 行展示，其中「`w-[70vw]` 生效」含 `w-full` 被清、「三档清掉」含 3 项子断言）：
| 断言 | 结果 |
|---|---|
| `w-[70vw]` 生效、`w-full` 被清 | PASS |
| 基线 `max-w-[70vw]` | PASS |
| `sm:max-w-[70vw]` | PASS |
| `lg:max-w-[70vw]` | PASS |
| `sm:max-w-sm` / `sm:max-w-lg` / `lg:max-w-xl` 全部清掉 | PASS |
| `max-w-[calc(100%-2rem)]` 清掉 | PASS |
| `flex` 覆盖基础 `grid` | PASS |

**② 语法**：`PiAgentsTab.tsx` 经 TypeScript `createSourceFile` 校验 **0 error**。

**③ 宽度安全**：工具区容器 `AdminTreeNavLayout` 在 `lg` 以下自动上下堆叠、`lg` 起左栏固定 288px 并排，70vw 在各断点都不会挤坏布局。

**④ 空白**：`git diff --check` 无输出。

**待办**：`yarn typecheck` / `yarn test` 未跑（按项目规则门禁由用户手动触发）。
