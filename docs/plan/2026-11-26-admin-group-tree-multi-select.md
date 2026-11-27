## 功能：分组树纯分类形态（左树分类骨架 + 右栏全展开 + 搜索隐藏）

- **状态**：已实现（待门禁）
- **日期**：2026-11-26
- **硬约束**：**不得影响任何现有使用页面**（用户 2026-11-26 追加）。
- **第三轮需求推翻双模式**（用户 2026-11-26 追加两条）：「这个是组件是默认是多选，不需另外的多选模式按钮」+「默认情况下，左侧分组只显示分组、不显示分组内容，右侧才显示分组内容」→ 删掉 `AdminSwitch` 模式开关，只保留唯一形态。详见文末「第三轮：取消双模式」。

### 需求原文与拆解

用户原话四项：

1. 多选模式下，「分类」在左侧底下**具体项不展开**；
2. 全部成员在**右栏展开**；
3. 分组树正上方的**搜索也隐藏**；
4. 「使用变量管理」，**默认不启用多选和隐藏搜索**；参照 `/admin/pi/tools/` 的分组树。

三点已拍板（AskUserQuestion 回复）：

| 分叉 | 结论 |
|---|---|
| 第 4 条「变量管理」的含义 | **用变量（prop / state）控制开关**，不新建「变量管理」页。全仓 `变量管理` / `VariablesApp` / `variable-manage` 在 `src/`、`migrations/`、`main`/`develop`/`feature/pi-ai-module` 全部分支 **0 命中**，确认不存在该页面 |
| 多选模式右栏形态 | **按分组分节一次性平铺**（每组一个小标题 + 已选计数，成员全列） |
| 多选模式下搜索框 | **只在多选模式下隐藏，不删除**——代码保留、由开关门控，单模式照常显示 |

> 第三轮拍板：搜索框仍然**隐藏、逻辑保留**（复查时用户再次确认「隐藏起，不是删除」），门控条件从 `!multiSelect` 改为常量 `TOOL_SEARCH_VISIBLE = false`。

---

## 硬约束「不得影响现有页面」的兑现方式：改隔离，不改兼容

上一版方案走的是「给 `AdminGroupTree` 加 3 个可选 prop、默认值保持旧行为」。这在语义上向后兼容，但**不满足这条硬约束的严格读法**：

- 共享组件 227 行，基线时被 7 个文件 import（工作区再引入 2 个，共 9 个）；即使默认值不变，`GroupNode` 里插入一条分支就改了所有这些文件的**运行时渲染函数体**，任何一处笔误（缩进、条件优先级、`cn` 参数顺序）都会同时打穿它们。
- 兼容性靠「默认值不变」这个**约定**保证，不靠**结构**保证；约定能被后续改动破坏，结构不能。

因此本版改为**结构性隔离**：

| | 上一版（扩展） | 本版（隔离） |
|---|---|---|
| `AdminGroupTree.tsx` 改动行数 | ~40 行（加分支） | **0 行** |
| 现有消费者的运行时路径 | 共享组件函数体被修改 | **完全不经过新代码**，import 图不变 |
| 「不影响现有页面」的证明方式 | 论证「默认值等价」 | **`git diff --stat` 该文件为空 + 8 个消费者 diff 为空**，可机械核验 |
| 新增文件 | 0 | 2（1 个组件 + 1 个测试） |

多选形态本质上是**另一种控件**（分类目录，无层级、无展开、无成员），不是分组树的变体。给它独立文件，比在共享文件里分叉更贴合「一个组件一件事」。

---

### 落点

- 层级：`src/components/admin/shared/`（新增控件）+ `src/components/admin/pi/`（唯一消费者）+ `src/shared/i18n/`（文案）+ `docs/zh/`（组件指南）。
- 分层约束：新组件是纯受控展示组件（零内部状态、不认识业务、不 import `@/server/*`），符合 `AGENTS.md` §3 三条铁律。
- 是否新增模块：**是**（新增一个展示控件）。但**不新增页面、不新增权限码、不新增端点、不新增迁移**——`09-new-module.md` §0 查重结论：既有 `AdminGroupTree` 形态不匹配（它必须展开成员），强行塞进去会违反隔离约束。

### 查重与扩展点

| 查重对象 | 结论 |
|---|---|
| `AdminGroupTree.tsx`（227 行，当前 `git diff` 为空） | 两层 / 三层分组树，8 个 prop，**无多选概念**。本次**零改动** |
| `PermissionTreeNode.tsx` 导出原语 | `TREE_ROW_CLASS` / `TREE_ROW_SELECTED_CLASS` / `TreeBadge` / `PermissionBranchToggle` **全部已 export**，新组件只 import 复用，不改原文件 → 视觉与单模式逐像素一致 |
| `AdminTreeNavLayout.tsx` | 布局壳只认 `nav` / `children` 两槽，新控件塞 `nav` 槽即可，**零改动** |
| `AdminTreeSearchInput.tsx` | 搜索框是页面侧组件，不在树内部 → 「隐藏搜索」必然是页面层条件渲染，**零改动** |
| `PiToolsTab.tsx`（用户指定参照） | 左树 5 分类 → 21 工具叶子，手风琴单展开；是**单模式**参照系，本次不改它一行 |
| `PiAgentsTab.tsx:384-444` | 已有真多选（左树 + 右栏 checkbox），但右栏只显当前一类、左树展开叶子并带搜索 → **唯一改动对象** |
| `tests/unit/components/admin-group-tree.test.ts` | 现有 10 个 it 覆盖两层/三层/空态/选中态 → **零改动**，新组件另开测试文件 |

扩展点判定：**加组件**。不加页面、不加权限码、不加端点、不加迁移、`AdminPageGuards.ts` 不动。

---

### 影响面

**改动 6 个已有文件 + 新增 2 个文件**（第三轮后现值；初版计划里另有 1 个测试新增、i18n 7 键，已在第三轮收敛）：

| 文件 | 类型 | 改动 |
|---|---|---|
| `src/components/admin/shared/AdminGroupCategoryNav.tsx` | **新增** | 分类目录控件（96 行）：只渲染分类行，无展开箭头、无成员、无嵌套 |
| `src/components/admin/pi/PiAgentsTab.tsx` | 改 | 加 `activeCategory` / `toolSearch` state 与 `selectCategory` / `activeGroup` / `toggleGroupAll`；左栏只渲染 `AdminGroupCategoryNav`；右栏渲染 `ToolPickerGroup`（只渲染选中分类）；搜索框由 `TOOL_SEARCH_VISIBLE` 门控 |
| `src/shared/i18n/zh-CN.ts` | 改 | 相对 HEAD 净增 5 键（`toolsEmpty` / `groupSelected` / `groupSelectAll` / `groupClearAll` / `selectCategory`），同属 `pi.agents` 命名空间 |
| `src/shared/i18n/en.ts` | 改 | 同上 5 键英文镜像 |
| `tests/unit/components/admin-group-category-nav.test.ts` | **新增** | 新组件 6 个 it |
| `tests/unit/components/admin-pi-agents-tool-picker.test.ts` | **新增（第三、四轮两次重写）** | 接线断言 6 个 it |
| `docs/zh/admin-group-tree.md` | 改 | §2 补一句「纯分类形态另用 `AdminGroupCategoryNav`」+ 新增 §11 + §7 补第 9 条 |
| `docs/zh/07-frontend-and-styles.md` | 改 | 附录补 1 行指向 §11 |
| `docs/plan/featureList.md` | 改 | 1 行状态 |
| 本文件 | 改 | plan 自身 |

> 上表 10 行 = 2 新增 + 7 修改 + 本文件；其中 `PiAgentsTab.tsx` 的改动含在途的单模式工具区重构（见文末 SCOPE-CREEP 条），不全是本功能引入。

**明确零改动的文件（可 `git diff --stat` 机械核验为空）**：

1. `src/components/admin/shared/AdminGroupTree.tsx`
2. `src/components/admin/shared/AdminTreeNavLayout.tsx`
3. `src/components/admin/shared/AdminTreeSearchInput.tsx`
4. `src/components/admin/rbac/PermissionTreeNode.tsx`
5. `tests/unit/components/admin-group-tree.test.ts`
6. 8 个既有分组树消费者（`AdminGroupTree` 共 9 个 import 点，第 9 个是本功能的改动对象 `PiAgentsTab.tsx`）：`ApiExplorerApp.tsx`、`BookChapterApp.tsx`、`BookInfoApp.tsx`、`FangYaoApp.tsx`、`MingCiApp.tsx`、`PiToolsTab.tsx`、`UsersApp/index.tsx`、`YaoAliaApp.tsx`
   - `ZhongYaoApp.tsx` **不是**消费者：该文件 173 行注释明确「因此不引 `AdminGroupTree`」，它只用 `AdminTreeNavLayout` 容器。
7. `CONTEXT.md`（术语不变：多选下的分类行本就不显示徽章，单模式徽章「全量口径」约定未被触碰）

**D1 / 端点 / 权限码**：零。纯前端，无 SQL、无迁移。

**上游隔离**：涉及文件均为本项目自建，非 origin=andylxy/microfeed 上游文件。无架构决策分叉需新写 ADR（纯展示层新增控件，不改数据模型与授权边界）。

---

### 待拍板点（三处，各有建议）

#### D1 多选模式开关的承载形态

**根因**：需求第 4 条要求「默认不启用」。若只做一个默认 `false` 的 prop 而无切换入口，用户永远看不到多选模式，「默认不启用」退化成「实际不存在」。

| 方案 | 改动文件数 | 新增代码行数量级 | 新增 i18n 键 | 新增测试 | 风险 |
|---|---|---|---|---|---|
| A. 工具区放 `AdminSwitch`（默认关） | 3 | ~15 | 2 | 1 | 同屏出现「多选模式（视图）」与「可用工具（数据）」两层语义，需 hint 说清 |
| B. 硬编码常开 | 2 | ~5 | 0 | 1 | 无回退路径，单模式分支变死代码，想看对比得改代码重发 |
| C. 开关存 localStorage | 3 | ~25 | 2 | 2 | 多一层持久化契约与键迁移负担，与本页其它偏好（无）不成体系 |

**建议：A**。唯一同时满足「默认关」+「能打开」的形态，且复用页面既有 `AdminSwitch`（`src/components/admin/shared/AdminSwitch/index.tsx`）。**代价**：多一个视图开关。

#### D2 多选模式下左树分类行是否可点（右栏锚点）

**根因**：需求 1 让左树只剩分类，需求 2 让右栏铺全部分类。左树从「导航」变「目录」，若完全不可点，看到 5 个分类名却点不动，与相邻的单模式反差突兀。

| 方案 | 新增 prop | 改动文件数 | 新增代码行数量级 | 风险 |
|---|---|---|---|---|
| A. 可点 + 高亮 + 右栏滚动到该分节 | `activeKey` + `onSelect`（本就必需） | 2 | ~25（含 `useRef` 分节表 + `scrollIntoView`） | `scrollIntoView` 会滚最近的滚动祖先（弹层内 `overflow-y-auto`），需真机确认没滚到页面外层 |
| B. 纯静态标签 | 0 | 2 | ~10 | 左树退化为装饰，失去导航语义 |

**建议：A**。`activeKey` + `onSelect` 是新组件的必需 prop（不含在 `AdminGroupTree` 之上追加），不构成对共享契约的扩张。**代价**：滚动祖先问题需现场验证，已写入验证清单。

#### D3 右栏每个分组头是否带「全选 / 取消全选」

**根因**：右栏平铺后逐条勾选成本随成员数线性增长（工具页 21 个）。但「全选」在 agent 工具场景是批量授权动作：勾满即给该 agent 全量写库权限。

| 方案 | 改动文件数 | 新增 i18n 键 | 新增代码行数量级 | 风险 |
|---|---|---|---|---|
| A. 按分组「全选 / 取消全选」 | 2 | 2 | ~18 | 单组最大 7 项（书目检索），仍属批量授权 |
| B. 只显示「已选 3 / 5」，无批量动作 | 2 | 1 | ~8 | 成员多时点击成本仍在 |

**建议：A，且限定「按分组」不做「全页全选」**。按分组把风险限制在单类（时间 1 / 书目检索 7 / 记忆读写 5 / 任务规则 5 / 提议待确认 3），不会一次给满 21 个。**代价**：写库类分组内仍有一键全给，故 `multiSelectHint` 必须写明这是按分类全选。

---

### 实施边界

**改动范围（10 个文件：2 新增 + 7 修改 + 本文件）**

新增：
1. `src/components/admin/shared/AdminGroupCategoryNav.tsx`
2. `tests/unit/components/admin-group-category-nav.test.ts`

修改：
3. `tests/unit/components/admin-pi-agents-tool-picker.test.ts`（初版新增，第三轮重写）
4. `src/components/admin/pi/PiAgentsTab.tsx`
5. `src/shared/i18n/zh-CN.ts`
6. `src/shared/i18n/en.ts`
7. `docs/zh/admin-group-tree.md`
8. `docs/zh/07-frontend-and-styles.md`
9. `docs/plan/featureList.md`
10. `docs/plan/2026-11-26-admin-group-tree-multi-select.md`（本文件）

**排除范围（明确不做）**

- **不改** `AdminGroupTree.tsx` 任何一行（含注释）。这是硬约束的第一条兑现。
- **不改** 其余 8 个分组树消费者的任何一行。
- **不改** `AdminTreeNavLayout.tsx` / `AdminTreeSearchInput.tsx` / `PermissionTreeNode.tsx`。
- **不改** `tests/unit/components/admin-group-tree.test.ts`（现有 10 个 it 原样保留）。
- **不新建**「变量管理」页面。
- **不删** 搜索框代码与 `toolSearch` state：只由 `TOOL_SEARCH_VISIBLE` 门控。
- **不改** `CONTEXT.md`（术语无新增、无变更）。
- **不新增** 权限码、D1 迁移、API 端点、`AdminPageGuards` 登记。
- **本功能不写后端代码**，也不碰 `pi_tool_registry` 启停逻辑与 agent 预设保存契约。
  但前端依赖工具注册页那条在途线新增的服务端下发——`listAvailableTools` 返回 `category` 与 `categoryOrder`、`piToolMeta()`、`pi.tools.*` 整段 i18n 键，这些在 HEAD 上都不存在。单独提交会断（提交边界见文末同名小节）。

**是否允许新增文件**：允许，**且仅限上列 3 个**。组件落 `src/components/admin/shared/`（与 `AdminGroupTree.tsx` 同目录同层），测试落 `tests/unit/components/`（与该目录现有 `admin-*.test.ts` 同族）。

**文档同步**：必须。`docs/zh/admin-group-tree.md`（§2 一句 + 新 §11 + §7 第 9 条）与 `docs/zh/07-frontend-and-styles.md`（1 行指针）。

**验证**：测试**只写不跑**；门禁（`yarn test` / `typecheck` / `.microfeed-gate-subset`）**只由用户手动触发**。自验用只读手段：`git diff --stat` 核验零改动清单、`grep` 核验 4 个新 i18n 键两份语言文件均存在、`grep` 核验其余消费者无 `AdminGroupCategoryNav` 引用。

> **注意**：以下「精确改动规范」保留初版（双模式）原文作为演进记录，其中带 `multiSelect` 双分支的段落已被**第三轮**推翻。以实际代码为准，最终形态见文末「第三轮：取消双模式」。

---

### 精确改动规范

#### 1. 新增 `src/components/admin/shared/AdminGroupCategoryNav.tsx`

**(1.1) 文件头注释**（中文、解释为什么单独一个文件）

```tsx
/**
 * 分类目录控件（分组树的纯分类形态，用户 2026-11-26）。
 *
 * 与 `AdminGroupTree` 并列的独立控件：这里没有层级、没有展开箭头、没有成员行、
 * 没有嵌套，只有一列可点的分类。独立成文件，是为了让 `AdminGroupTree` 保持零改动
 * ——它被 9 个文件 import（基线 7 个，本次工作区再引入 2 个），任何分支插入都会
 * 同时改动这些文件的渲染路径。
 *
 * 行样式从 `PermissionTreeNode` 具名导入（`TREE_ROW_CLASS` / `TREE_ROW_SELECTED_CLASS`
 * / `TreeBadge`），不复制常量，保证与分组树逐像素一致、样式只维护一处。
 *
 * 完全受控：选中项与回调都由调用方持有，本组件不认识任何业务概念。
 */
```

**(1.2) 导出类型**

```ts
/** 一个分类行：`key` 由调用方保证在本次渲染内唯一（用于 `aria-current` 与回调）。 */
export interface AdminCategoryNavItem {
  key: string;
  label: string;
}

interface AdminGroupCategoryNavProps {
  items: readonly AdminCategoryNavItem[];
  /** 当前高亮的分类键；`null` 表示不高亮任何行。 */
  activeKey: string | null;
  onSelect: (key: string) => void;
  /** 行尾徽章内容（如「已选 3 / 5」）。不传则不渲染徽章。 */
  badgeOf?: (key: string) => ReactNode;
  /** 不参与选中的总览行（与 `AdminGroupTree` 的 `root` 同视觉）；不传则不渲染。 */
  root?: {label: string; count: number};
}
```

> `root.icon` 初版计划里写过，实现时发现无任何调用方传入，已在 code-review 第一轮删除（见「双轴 code-review 的整改记录」第 4 条）。

**(1.3) 具名导入**（仅 import，不改原文件）

```ts
import type {ReactNode} from "react";
import {ChevronRightIcon} from "lucide-react";
import {
  TREE_ROW_CLASS,
  TREE_ROW_SELECTED_CLASS,
  TreeBadge,
} from "@/components/admin/rbac/PermissionTreeNode";
import {cn} from "@/lib/utils";
```

**(1.4) 渲染结构**

```
<>
  {root && (<div className={cn(TREE_ROW_CLASS, "gap-1.5")}> 与 AdminGroupTree root 块逐字相同的四件：箭头占位 span（size-6 居中 ChevronRightIcon）、root.icon、label、TreeBadge )}

  <ul className="flex flex-col gap-0.5">
    {items.map(item => (
      <li key={item.key}>
        <button
          aria-current={item.key === activeKey ? "true" : undefined}
          className={cn(
            TREE_ROW_CLASS,
            "w-full justify-start text-left text-sm",
            item.key === activeKey
              ? cn(TREE_ROW_SELECTED_CLASS, "font-medium text-foreground")
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
          onClick={() => onSelect(item.key)}
          type="button"
        >
          <span aria-hidden="true" className="size-6 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {badgeOf && <TreeBadge>{badgeOf(item.key)}</TreeBadge>}
        </button>
      </li>
    ))}
  </ul>
</>
```

要点：无 `<PermissionBranchToggle>`、无 `<ul>` 子列表、无 `expandedKeys`、无 `emptyLeafText` / `emptyTreeText`。行首 `size-6` 空占位与分组树的箭头按钮同宽，分类名的纵向位置与分组树一致。

#### 2. 改 `src/components/admin/pi/PiAgentsTab.tsx`

**(2.1) import**：`useRef` 加入 react 具名导入；新增 `import {AdminGroupCategoryNav} from "@/components/admin/shared/AdminGroupCategoryNav";`；新增 `import AdminSwitch from "@/components/admin/shared/AdminSwitch";`。**保留** `AdminGroupTree` / `AdminTreeSearchInput` 的 import（单模式仍在用）。

**(2.2) state**（紧随现有 `toolSearch`）

```ts
/** 多选模式（用户 2026-11-26）：默认关。开则左栏只列分类、成员全部铺到右栏、搜索框隐藏。 */
const [multiSelect, setMultiSelect] = useState(false);
/** 多选模式下左栏高亮的分类（同时是右栏分节滚动的目标）。 */
const [activeGroupKey, setActiveGroupKey] = useState<string | null>(null);
/** 右栏分节节点表，供左栏点击时滚动定位。 */
const sectionRefs = useRef<Map<string, HTMLDivElement>>(new Map());
```

**(2.3) 开关 UI**：放在 `{t("pi.agents.tools")}` 标签同一行的右侧（`flex items-center justify-between`），`<AdminSwitch checked={multiSelect} onCheckedChange={setMultiSelect} label={t("pi.agents.multiSelect")} labelClassName="text-xs" />`；下一行 `multiSelectHint` 小字。

**(2.4) 左栏条件渲染**

- 搜索框：`{!multiSelect && (<AdminTreeSearchInput … />)}`。**代码与 `toolSearch` state 保留**。
- 树：`multiSelect ? <AdminGroupCategoryNav .../> : <AdminGroupTree .../>`。

`AdminGroupCategoryNav` 传参：

```tsx
items={treeGroups.map((group) => ({key: group.key, label: group.label}))}
activeKey={activeGroupKey}
onSelect={selectGroupAnchor}
badgeOf={(key) => {
  const group = treeGroups.find((entry) => entry.key === key);
  const total = group?.leaves.length ?? 0;
  const picked = group?.leaves.filter((leaf) => form.toolNames.includes(leaf.id)).length ?? 0;
  return t("pi.agents.groupSelected", {selected: picked, total});
}}
root={{label: t("pi.tools.rootLabel"), count: availableTools.length}}
```

`AdminGroupTree` 在原位置保留、原 prop 全保留，仅整体包进 `!multiSelect` 分支。

**(2.5) 右栏条件渲染**

- `!multiSelect`：现有 `visibleTools` 分支**原样保留**（含 `selectCategory` 空态）。
- `multiSelect`：遍历 `treeGroups.filter((group) => group.leaves.length > 0)`，每节：

```tsx
<div
  className="flex flex-col gap-1.5"
  id={`pi-agent-tool-group-${group.key}`}
  key={group.key}
  ref={(node) => {
    if (node) sectionRefs.current.set(group.key, node);
    else sectionRefs.current.delete(group.key);
  }}
>
  <div className="flex items-center justify-between gap-2 border-b pb-1">
    <span className="text-sm font-medium">{group.label}</span>
    <span className="flex items-center gap-2">
      <span className="text-xs text-muted-foreground">
        {t("pi.agents.groupSelected", {selected: picked, total: group.leaves.length})}
      </span>
      <Button
        aria-pressed={picked === group.leaves.length}
        onClick={() => toggleGroupAll(group, picked !== group.leaves.length)}
        size="sm"
        type="button"
        variant="ghost"
      >
        {picked === group.leaves.length ? t("pi.agents.groupClearAll") : t("pi.agents.groupSelectAll")}
      </Button>
    </span>
  </div>
  {/* 成员行：与单模式完全相同的 <label><input type="checkbox"/>…</label> 结构 */}
</div>
```

成员行结构**直接复用单模式那段 JSX 原文**（`<label className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted">` + checkbox + `font-mono text-xs` 名 + `text-xs` 说明），不另写一套，避免两处样式漂移。

**(2.6) 新增两个回调**

```ts
/** 左栏点分类：高亮它，并把右栏对应分节滚到视口顶部。 */
const selectGroupAnchor = (key: string): void => {
  setActiveGroupKey(key);
  sectionRefs.current.get(key)?.scrollIntoView({block: "start"});
};

/** 按分组全选 / 取消全选：只动该组成员，不影响其它分类已选项。 */
const toggleGroupAll = (group: AdminTreeGroup, next: boolean): void => {
  const ids = group.leaves.map((leaf) => leaf.id);
  setForm((current) => ({
    ...current,
    toolNames: next
      ? [...new Set([...current.toolNames, ...ids])]
      : current.toolNames.filter((name) => !ids.includes(name)),
  }));
};
```

**(2.7) 不变项**：`load` / `save` / `openCreate` / `openEdit` / `resetToolNav` / `toggleTool` / `remove` / `toggleEnabled` / `setAsDefault` / 预设列表与弹层外壳 / 现有单模式全部渲染分支，均不改。

#### 3. i18n（zh-CN + en 镜像，5 键，`pi.agents` 命名空间）

| 键 | zh-CN | en |
|---|---|---|
| `multiSelect` | 多选模式 | Multi-select |
| `multiSelectHint` | 开：左栏只列出分类，工具全部在右侧按分类展开，搜索框隐藏。「全选」会把该类工具一次全部勾上。 | On: the left pane lists categories only, tools expand on the right grouped by category, and the search box is hidden. "Select all" checks every tool in that category at once. |
| `groupSelected` | 已选 {{selected}} / {{total}} | {{selected}} of {{total}} selected |
| `groupSelectAll` | 全选 | Select all |
| `groupClearAll` | 取消全选 | Clear |

占位符必须 `{{name}}` 双花括号。`t()` 不强校验键名，写完必须 `grep` 两份语言文件确认真实存在。

#### 4. 测试（只写不跑）

**(4.1) 新增 `tests/unit/components/admin-group-category-nav.test.ts`，6 个 it**（`renderToStaticMarkup` 静态渲染，与 `admin-group-tree.test.ts` 同范式）

1. 渲染全部分类名，且**不渲染任何成员行**（传入的 item 无成员概念，断言输出不含叶子类名 `w-full rounded-[10px] px-3 py-2`）。
2. **不渲染展开箭头**（`not.toContain('aria-expanded')`），行首为 `size-6` 空占位。
3. `badgeOf` 未传时不渲染 `TreeBadge`（`not.toContain("rounded-full bg-muted")`）；传了则渲染其返回值。
4. `activeKey` 命中行带 `bg-primary/10 ring-1 ring-inset ring-primary/20` 且 `aria-current="true"`；未命中行不带。
5. `root` 不传时不渲染总览行；传了则 label 与 count 同时出现。
6. 每行 `type="button"`（不提交表单）且 `onSelect` 只被传入未被误触发（静态渲染不派发点击）。

**(4.2) 新增 `tests/unit/components/admin-pi-agents-tool-picker.test.ts`，4 个 it**（源码断言 + i18n 镜像，同 `admin-pi-audit-log.test.ts` 范式）

1. `PiAgentsTab.tsx` 同时含 `AdminGroupCategoryNav` 与 `AdminGroupTree`，且两者由 `multiSelect` 三元切换（断言 `multiSelect ?` 与两个组件名同现）。
2. **搜索框是「隐藏」而非「删除」**：断言 `{!multiSelect && (` 与 `AdminTreeSearchInput` 同现，且 `setToolSearch` / `toolSearch` 仍存在。
3. 右栏多选分支含 `toggleGroupAll` / `scrollIntoView` / `groupSelected` / `sectionRefs`。
4. 5 个新键在 `src/shared/i18n/zh-CN.ts` 与 `src/shared/i18n/en.ts` 两份均存在（读文件字符串断言）。

**(4.3) 零改动断言（不新增测试，靠 `git diff` 核验）**：`tests/unit/components/admin-group-tree.test.ts` 的 10 个 it 原样通过即证明共享组件行为未变。

#### 5. 文档

**(5.1) `docs/zh/admin-group-tree.md`**

- §2 契约块后补一段：

> **多选形态不复用本组件**：需要「左栏只列分类、成员在右栏批量勾选」时用同目录的 `AdminGroupCategoryNav`（见 §11）。它属于另一个控件——共享组件被 9 个文件 import，加分支会同时改动这些文件。

- 新增 `## 11. 多选形态：AdminGroupCategoryNav（左栏分类骨架 + 右栏全展开）`，含：为什么独立成组件（隔离代价对比）、5 个 prop 契约、`PiAgentsTab` 完整接线示例（开关 + 搜索门控 + 左栏切换 + 右栏分节 + `sectionRefs` 滚动）、与 `AdminGroupTree` 差异表（箭头/成员/徽章/嵌套/空态/搜索）六行、注意事项三条（多选下不存在展开态、成员过滤口径由页面给、`scrollIntoView` 的滚动祖先）。
- §7 检查清单补第 9 条：「需要批量勾选时用 `AdminGroupCategoryNav`，成员平铺与全选动作留在页面；不要给 `AdminGroupTree` 加多选状态」。

**(5.2) `docs/zh/07-frontend-and-styles.md`**：附录「AdminGroupTree」条目（现 82-85 行）补一句「多选形态（左栏分类骨架 + 右栏全展开）用同目录 `AdminGroupCategoryNav`，见该文 §11」。

#### 6. 进程日志

`docs/plan/featureList.md` 已有本功能行（📋 规划中），完成后回写 `✅ 已完成` 并贴 `git diff --stat` 证据。

---

### 实施清单（原子操作，按序执行）

> 第 7~14、15~16、18 条为初版（双模式）写法；第三轮改为「删开关、只留唯一形态」，终稿见文末「第三轮：取消双模式」。清单本身保留作为演进记录。

1. 新建 `src/components/admin/shared/AdminGroupCategoryNav.tsx`：写文件头注释（为何独立成组件）。
2. 同文件：具名导入 `TREE_ROW_CLASS` / `TREE_ROW_SELECTED_CLASS` / `TreeBadge` / `cn` / `ChevronRightIcon`。
3. 同文件：导出 `AdminCategoryNavItem` 接口与 `AdminGroupCategoryNavProps`（5 prop）。
4. 同文件：实现 `root` 总览行（与 `AdminGroupTree` root 块同视觉）。
5. 同文件：实现分类行 `<ul>` + `<li>` + `<button>`（`aria-current` / 选中态 / `size-6` 占位 / `badgeOf` / `type="button"`）。
6. 新建 `tests/unit/components/admin-group-category-nav.test.ts`：写 6 个 it。
7. 改 `src/components/admin/pi/PiAgentsTab.tsx`：`useRef` 加入 react 导入。
8. 同文件：新增 `AdminGroupCategoryNav` 与 `AdminSwitch` 两条 import（保留原有两条）。
9. 同文件：加 `multiSelect` / `activeGroupKey` state 与 `sectionRefs`。
10. 同文件：加 `selectGroupAnchor` / `toggleGroupAll` 两个回调。
11. 同文件：工具标签行加 `AdminSwitch` 与 `multiSelectHint`。
12. 同文件：`AdminTreeSearchInput` 包 `{!multiSelect && ( … )}`（代码与 state 保留）。
13. 同文件：左栏改为 `multiSelect ? <AdminGroupCategoryNav …/> : <AdminGroupTree …/>`，`AdminGroupTree` 原 prop 全保留。
14. 同文件：右栏加 `multiSelect` 分节分支（节标题 + `groupSelected` + 全选/取消全选 + 成员行复用原文 + `ref`），并保留原 `visibleTools` 分支。
15. 改 `src/shared/i18n/zh-CN.ts`：`pi.agents` 下追加键。
16. 改 `src/shared/i18n/en.ts`：同键英文镜像。
17. `grep` 校验新键在两份语言文件各命中 1 次。
18. 新建 `tests/unit/components/admin-pi-agents-tool-picker.test.ts`：写接线断言。
19. 改 `docs/zh/admin-group-tree.md`：§2 契约后补「纯分类形态不复用本组件」说明段。
20. 同文件：新增 §11 整节。
21. 同文件：§7 检查清单补第 9 条。
22. 改 `docs/zh/07-frontend-and-styles.md`：附录条目补 1 行指向 §11。
23. `git diff --stat -- src/components/admin/shared/AdminGroupTree.tsx src/components/admin/shared/AdminTreeNavLayout.tsx src/components/admin/shared/AdminTreeSearchInput.tsx src/components/admin/rbac/PermissionTreeNode.tsx tests/unit/components/admin-group-tree.test.ts` → **必须为空**。
24. `git diff --stat` 核对 8 个既有消费者 `ApiExplorerApp.tsx` / `BookChapterApp.tsx` / `BookInfoApp.tsx` / `FangYaoApp.tsx` / `MingCiApp.tsx` / `PiToolsTab.tsx` / `UsersApp/index.tsx` / `YaoAliaApp.tsx` → **必须为空**（这 8 个之外没有第 9 个消费者：`AdminGroupTree` 的第 9 个 import 点就是本次改动对象 `PiAgentsTab.tsx`）。
25. `grep -rn "AdminGroupCategoryNav" src/` → 命中必须**只落在 2 个文件**（`AdminGroupCategoryNav.tsx` 自身定义 + `PiAgentsTab.tsx` 引用）。判定标准是「文件数 = 2」而不是「行数 = 2」。
26. 改 `docs/plan/featureList.md`：状态回写（实现完成后）。
27. 报告改动文件清单与「待用户确认是否提交」，**不自动 `git add` / `commit`**。

---

### 完成记录（做完后补，必须绑真实证据）

- **实际改动文件**（与「影响面」逐项对上，2 新增 + 7 修改；行数全部为 `wc -l` 口径，第三轮后的现值）：

| 文件 | 类型 | 实测 |
|---|---|---|
| `src/components/admin/shared/AdminGroupCategoryNav.tsx` | 新增 | 96 行 |
| `tests/unit/components/admin-group-category-nav.test.ts` | 新增 | 79 行 |
| `tests/unit/components/admin-pi-agents-tool-picker.test.ts` | 新增（第三、四轮两次重写） | 115 行 |
| `src/components/admin/pi/PiAgentsTab.tsx` | 改 | HEAD 309 → 574 行（+265；`numstat` 281+/16−）。会话内峰值 649 → 574（−75）。**574 是分组树完成时的值**；此后弹层宽度调整再 +15，现 589 |
| `src/shared/i18n/zh-CN.ts` | 改 | 相对 HEAD 净增 5 键（`git diff` 共 133 行 = 113+/20−，含在途 ADR-0097/0098/0099 改动） |
| `src/shared/i18n/en.ts` | 改 | 相对 HEAD 净增 5 键（同上，129 行 = 111+/18−） |
| `docs/zh/admin-group-tree.md` | 改 | HEAD 436 → 542 行（+106；§2 说明 + §11 四小节 + §7 第 9 条） |
| `docs/zh/07-frontend-and-styles.md` | 改 | +2 行 |
| `docs/plan/featureList.md` | 改 | 1 行状态 |
| `docs/plan/2026-11-26-admin-group-tree-multi-select.md` | 新增 | 本文件 |

> i18n 两个文件的 `git diff --stat` 数字大于本次实际改动，是因为工作区里已有 ADR-0097 / ADR-0098 / ADR-0099 的在途改动。本次相对 HEAD 净增 **5 个键**（`toolsEmpty` / `groupSelected` / `groupSelectAll` / `groupClearAll` / `selectCategory`），已用 `git diff -U0` 逐键核验：这 5 个键是 **+5 行 / 0 删除**。同批还改写了 `toolsHint`（中英各删 1 行、加 1 行），所以整文件 diff **不是**零删除（zh 113+/20−、en 111+/18−）。上一轮临时加过的 `multiSelect` / `multiSelectHint` 已在第三轮随开关一起删除，从未进入 HEAD。

- **证据**

  **① 隔离证据（本功能核心，全部实测）**

  ```
  # 5 个共享文件：零改动
  $ git diff --stat -- src/components/admin/shared/AdminGroupTree.tsx \
      src/components/admin/shared/AdminTreeNavLayout.tsx \
      src/components/admin/shared/AdminTreeSearchInput.tsx \
      src/components/admin/rbac/PermissionTreeNode.tsx \
      tests/unit/components/admin-group-tree.test.ts
  （无输出）

  # 8 个既有消费者：零改动
  $ git diff --stat -- src/components/admin/api/ApiExplorerApp.tsx \
      src/components/admin/book-chapter/BookChapterApp.tsx \
      src/components/admin/book-info/BookInfoApp.tsx \
      src/components/admin/fang-yao/FangYaoApp.tsx \
      src/components/admin/ming-ci/MingCiApp.tsx \
      src/components/admin/pi/PiToolsTab.tsx \
      src/components/admin/rbac/UsersApp/index.tsx \
      src/components/admin/yao-alia/YaoAliaApp.tsx
  （无输出）
  ```

  **② 引用范围**：`grep -rn "AdminGroupCategoryNav" src/` 命中 5 处，全部落在 2 个文件——`AdminGroupCategoryNav.tsx` 自身 3 处（接口 1 + 函数 2）、`PiAgentsTab.tsx` 2 处（import 1 + 使用 1）。**无第三个页面被牵连**。

  **③ i18n 双份核验**（逐键计数，各命中 1 次）：`toolsEmpty` / `groupSelected` / `groupSelectAll` / `groupClearAll` / `selectCategory`，`zh-CN` 与 `en` 各 1/1；`multiSelect` / `multiSelectHint` 双语各 **0 命中**（第三轮随开关删除）。

  **④ 静态结构自检**：两个改动文件的花括号 / 圆括号 / 方括号配平均为 0（`node -e` 逐字符计数）。

  **⑤ 测试断言与源码逐条对账**（终稿：两份测试共 12 个 `it`，断言逐条对照源码命中）

  ```
  # PiAgentsTab.tsx —— admin-pi-agents-tool-picker.test.ts 的 6 个 it
  AdminGroupCategoryNav / activeKey={activeCategory} / onSelect={selectCategory}   命中
  not.toContain("<AdminGroupTree") / "{multiSelect ? ("  命中（形态唯一）
  TOOL_SEARCH_VISIBLE=false / {TOOL_SEARCH_VISIBLE && ( / setToolSearch   命中（隐藏不删）
  setActiveCategory(null) / const activeGroup = useMemo( / group={activeGroup}   命中（默认不加载）
  not.toContain: ToolPickerAllGroups / nonEmptyGroups / registerSection / sectionRefs / scrollIntoView   命中（机制已下线）
  ToolPickerGroup / toggleGroupAll / !ids.includes(name) / pi.tools.emptyCategory   命中

  # AdminGroupCategoryNav.tsx —— admin-group-category-nav.test.ts 的 6 个 it
  aria-hidden="true" class="size-6 shrink-0"  命中（行首空占位，无展开箭头）
  not.toContain("aria-expanded") / LEAF_ROW_CLASS 成员行类名  命中（无成员行）
  rounded-full bg-muted   命中（来自 PermissionTreeNode.tsx:214 TreeBadge）
  bg-primary/10 ring-1 ring-inset ring-primary/20   命中（来自同文件 :42 常量）
  aria-current="true" 单行 / type="button" 逐行   命中
  ```

  > 注：`rounded-full bg-muted` 与选中态类名串**不在新控件源码里**，它们分别来自 `TreeBadge` 组件的纯字面量 className 与 `TREE_ROW_SELECTED_CLASS` 常量，经 `renderToStaticMarkup` 展开后才出现在输出中；`cn` = `clsx` + `twMerge`，与被合并的 `TREE_ROW_CLASS` 无冲突，不会被拆分或重排。**核验这类断言不能 grep 控件源码字面量，要顺着常量 / 子组件展开链找到原始字面量。**

  **⑥ 连带影响排查**（确认新键不打破既有门禁）

  ```
  tests/unit/pi-i18n-keys.test.ts:99  「pi.* 九个二级块在双语里键集一致」
    → 只比较 pi 下**二级键名**集合，不深入 pi.agents 内部；
      本次只在 pi.agents 内加 5 个叶子键，未新增二级块 → 不受影响
  scripts/check-i18n.ts  → 只查「双语键集差异」+「占位符不匹配」
    → 5 键双份各 1 命中；{{selected}}/{{total}} 双语一致 → 可过
  grep -rn "pi\.agents" tests/ --include=*.ts（排除本次新测试） → 0 命中
  ```

  **⑦ 组件契约逐项核对**（终稿）

  ```
  AdminGroupCategoryNav props：items / activeKey / onSelect / badgeOf / root
    → PiAgentsTab 调用处逐项对上；root.icon 已删（无调用方传入）
  Button 继承 @base-ui/react ButtonPrimitive.Props（NativeButtonProps）
    → type="button" 合法
  useTranslation 的 t 来自 react-i18next re-export，非强类型键 → 5 个新键靠测试锁镜像
  AdminGroupCategoryNav 不 import useTranslation（i18n 由调用方 t 传入）→ 0 处
  AdminSwitch / multiSelect 已随第三轮删除 → 源码与两份测试均 0 命中
  ```

  - 测试 / 构建：**未运行**。本轮测试只写不跑，门禁待用户手动触发 `.microfeed-gate-subset`。两份测试共 **12 个用例**（工具接线 6 + 分类导航 6）。
  - commit hash：未提交（用户明令禁止自动提交）。

- **结果**（终稿口径）：工具选择区按「新增独立控件」路线实现完毕，`AdminGroupTree` 及其 8 个其它消费者零改动（5 个共享文件 + 8 个消费者 = 13 个文件 `git diff` 实测为空）。左栏只列分类、右栏默认空态且点选分类才加载该分类成员、搜索框隐藏（state 与过滤链保留）、无模式开关。

- **遗留**（终稿口径，前两条为初版遗留，第三、四轮后已失效）：
  1. **门禁未跑**：`yarn typecheck` / `yarn test` / `yarn i18n:check` 待用户手动触发。`PiAgentsTab.tsx` 现 589 行（分组树完成时 574 行 + 弹层宽度 15 行），TS 类型错误风险未消除。
  2. **真机未验**：70vw 弹层在窄屏与 `lg` 断点的实际宽度、右栏空态到分类视图的切换，均需浏览器确认。
  3. **实现中修正的缺陷**（已修，记录备查）：初版给空分类态自造 `pi.agents.groupEmpty`，文案与 `pi.tools.emptyCategory` 逐字相同 → 删自造键、复用既有键；初版 `root.icon` 无调用方传入 → 删除。双模式相关缺陷（`filterActive`、`multiSelect` 复位、`scrollIntoView` 滚动）随第三、四轮整套机制下线，不再适用。


### 验证注意点（留给门禁与真机，终稿口径）

1. 新建 / 编辑两条入口都调 `resetToolNav()`，真机确认打开弹层时右栏落在空态引导、没有预加载任何分类。
2. 左栏点选分类后，右栏只渲染该分类成员；再点同一分类不取消，右栏保持当前分类。
3. 70vw 弹层在 `lg` 断点为 288px 左栏 + 右栏并排，`lg` 以下上下堆叠；真机确认窄屏不溢出。
4. 左栏徽章「已选 N / M」与右栏节标题计数同源（都来自 `form.toolNames` 派生），批量全选后两处同步变化。

### 双轴 code-review 的整改记录（2026-11-26 第二轮）

审查基线 `HEAD = 785b6bd`，范围 = 本功能未提交工作区。两轴各派一个子代理并行审查，再加人工独立核验。

**Standards 轴 5 项发现，全部已改**：

| # | 问题 | 级别 | 整改 |
|---|---|---|---|
| 1 | 注释禁用句式 13 处（`而不是` / `不是…：` / `不是…而是`） | HARD | 全部改写，复扫 6 个文件均为 0 |
| 2 | 黑话「落地」1 处（`admin-group-tree.md`） | HARD | 改「做法」 |
| 3 | 重复代码：单模式成员行与 `ToolPickerAllGroups` 成员行 18 行逐字相同 | JUDGEMENT | 抽出 `ToolMemberRow` 子组件，两处复用 |
| 4 | `root.icon` prop 无任何调用方传入 | JUDGEMENT | 从类型与渲染中删除 |
| 5 | `aria-pressed` 配随状态翻转的文案，读屏可读名称不稳定 | JUDGEMENT | 移除 `aria-pressed`，改为纯动作按钮（文案自带语义） |

**Spec 轴 12 项判定，2 项文档偏差已改**：

| # | 问题 | 整改 |
|---|---|---|
| 9 | `featureList.md:11` 称多选下「无徽章」，与实现 `badgeOf`「已选 N / M」矛盾 | 改为「分类行带『已选 N / M』行尾徽章」 |
| 12 | 实施清单 step 25 要求 grep 命中「恰好 2」，与完成记录实测 5 处矛盾 | 判定标准改为「命中只落 2 个文件」，行数写实为 5 |

其余 10 项 OK：四项需求全部兑现、硬约束经 `git diff --stat` 机械核验成立、文件数 10 与 spec 一致、i18n 5 键双语齐全、排除项未违反。

**SCOPE-CREEP（未处理，需用户定）**：`PiAgentsTab.tsx` 的 diff 混有单模式工具选择区重构（`availableTools` 由 `string[]` 改为 `AvailableTool[]`、`orderedCategories`、`expandedCategory`/`activeCategory`/`toolSearch`、`AdminGroupTree`+`AdminTreeNavLayout`+`AdminTreeSearchInput` 接线），不在本 plan 的「精确改动规范」内。该重构属另一份 plan（`2026-11-26-pi-tool-registry-standalone-page.md` §6 已列 `PiAgentsTab.tsx`）。是否拆分提交由用户决定。

**整改后复验**：9 个文件（`AdminGroupTree` + 8 消费者）`git diff --stat` 仍为空；`git diff --check` 无输出；3 个改动文件括号配平；`ReactNode` / `ChevronRightIcon` 无孤儿 import；测试未断言 `aria-pressed`，整改不会致红。

**第二轮追加整改（Standards 轴细化报告）**：

| # | 问题 | 实测 | 整改 |
|---|---|---|---|
| 6 | 数字不实：称 `AdminGroupTree` 为 229 行 | 实测 **227 行**（`git show HEAD` 一致） | 7 处文档全改为 227 |
| 7 | 数字不实：称 10 个消费者页面 | HEAD 基线 **7 个** import，工作区 **9 个**（本次引入 `PiAgentsTab`+`PiToolsTab`） | 7 处文档改为「9 个文件 import（基线 7 个）」 |
| 8 | 数字不实：称新控件 97 行 | 删 `icon` 后实测 **96 行** | 2 处改为 96 |
| 9 | 数字不实：称 i18n +5 键 | `pi.agents` 下本次净新增 **7 键**（多选 5 + 单模式重构 `toolsEmpty`/`selectCategory`） | 3 处改为 7 键并说明构成 |
| 10 | 黑话「对齐」1 处（plan「组件契约对齐」） | 命中 1 | 改「逐项核对」 |
| 11 | 死属性：`id={\`pi-agent-tool-group-${group.key}\`}` | 全仓 0 消费，滚动走 `sectionRefs` | 删除该 `id` |

**已知遗留（未处理，非本功能引入）**：

1. **跨文件重复**：`PiAgentsTab.tsx:157-186`（`categoryLabel` + `treeGroups`）与 `PiToolsTab.tsx:122-152` 是同一套逻辑，差异仅在数据源（`availableTools` vs `entries`）。`orderedCategories` 只存在于 `PiAgentsTab`，`PiToolsTab` 用内联 `useMemo` 实现等价逻辑。属单模式重构引入，建议后续提到 `pi/` 下共享 helper（否则真源漂移要改两处，属 Shotgun Surgery）。
2. **fast-fail 争议**：`PiAgentsTab.tsx:107` `data.categoryOrder ?? []` 与 `:463` `group?.leaves.length ?? 0` 属类型收窄用的可选链兜底，不改变错误传播路径（缺字段时列表仍渲染、计数为 0，不静默吞掉异常）。判定为 **不违规**，但若按最严口径读 fast-fail 可讨论。
3. **测试脆性**：`admin-pi-agents-tool-picker.test.ts:27,36` 断言 JSX 字面格式（`toContain("{multiSelect ? (")`），重排即红。仓库有 `admin-search.test.ts` 同类先例，非违规。
4. **测试跨模块拷私有常量**：`admin-group-category-nav.test.ts:43` 断言 `not.toContain("w-full rounded-[10px] px-3 py-2")`，该串是 `AdminGroupTree.tsx:61` 未导出的 `LEAF_ROW_CLASS`；`AdminGroupTree` 改样式时该断言会静默失效。
5. **Divergent Change**：`PiAgentsTab.tsx` 现 574 行，同时管预设 CRUD、工具导航、批量勾选、右栏空态。工具区 state 可与 `ToolPickerGroup` 一起下沉为独立 `ToolPicker` 组件。

---

### 第三轮：取消双模式，只保留唯一形态（2026-11-26）

**需求原文两条**：

1. 「这个是组件是默认是多选，不需另外的多选模式按钮」
2. 「默认情况下，左侧分组只显示分组，不显示分组内容，右侧才显示分组内容」

即上一轮的双模式设计（`AdminSwitch` 在「单模式 / 多选模式」之间切换）被推翻，改为**唯一形态**：左栏永远只有分类骨架，成员永远只在右栏按分类分节平铺。

**连带确认的分叉**（AskUserQuestion）：删掉模式开关后，原「搜索框隐藏」的门控条件消失。用户回答「**隐藏起，不是删除**」——搜索框不渲染，关键词 state、清空逻辑、`matchesSearch` 过滤链全部保留，由一个文件级常量 `TOOL_SEARCH_VISIBLE = false` 门控。

翻回 `true` 会渲染出搜索框并恢复关键词过滤，但**不等于回到原状**：`treeGroups` 按 `searchActive` 剔掉空分组，提示徽章的分母取过滤后的 `leaves.length`，所以有关键词时左栏只留命中分组、徽章变「n / 命中数」。这两处是关键词生效时的既定行为，不是缺陷。

**删除清单（逐项实测）**：

| 删除对象 | 位置 | 说明 |
|---|---|---|
| `multiSelect` / `setMultiSelect` state | `PiAgentsTab.tsx`（原 :93） | 形态不再可切 |
| `AdminSwitch` 及其 import | 原 :433-438 + import 行 | 页面上唯一的模式开关 |
| `resetToolNav` 里的 `setMultiSelect(false)` | 原 :126 | 无 state 可复位 |
| `activeGroupKey` / `setActiveGroupKey` | 原 :95 | 与 `activeCategory` 职责重复，合并为一个 |
| `expandedCategory` / `setExpandedCategory` | 原 :85 | 只有 `AdminGroupTree` 手风琴用 |
| `visibleTools` useMemo | 原 :185-190 | 右栏不再有「按当前分类过滤」的形态 |
| `openToolCategory` / `selectToolCategory` | 原 :192-198 | `AdminGroupTree` 的展开与选叶回调 |
| `AdminGroupTree` import（值） | 原 :21 | 保留 `import type {AdminTreeGroup}`，右栏分节仍用该类型 |
| `AdminTreeSearchInput` 门控 `!multiSelect` | 原 :431 | 改为 `TOOL_SEARCH_VISIBLE` |
| `filterActive = searchActive && !multiSelect` | 原 :151 | 删掉该别名，三处消费点直接改用 `searchActive` |
| 左栏三元 `{multiSelect ? Nav : Tree}` | 原 :439-479 | 只留 `AdminGroupCategoryNav` |
| 右栏三元 `{multiSelect ? AllGroups : 分类列表}` | 原 :483-507 | 只留 `ToolPickerAllGroups` |
| i18n `multiSelect` / `multiSelectHint` / `selectCategory` | 双语各 3 键 | 三键随 UI 一起下线 |

**重命名**：`selectGroupAnchor` → `selectCategoryAnchor`（不再有「分组」概念，`setActiveGroupKey` 并入 `setActiveCategory`）。

**保留不动**：`AdminGroupCategoryNav.tsx` 组件本身（本来就按「唯一形态」设计，只需改注释里的「多选形态」措辞）、`ToolPickerAllGroups`、`ToolMemberRow`、`toggleGroupAll`、`registerSection`、`sectionRefs`、3 个 i18n 键（`groupSelected` / `groupSelectAll` / `groupClearAll`）。

**测试改写**：`admin-pi-agents-tool-picker.test.ts` 原 4 个 `it` 里有两个直接断言 `"{multiSelect ? ("` 与 `"{!multiSelect && ("`，删除开关后必然变红。改写为 5 个 `it`：①左栏只有 `AdminGroupCategoryNav`、且不含 `AdminGroupTree`；②全文件不含 `multiSelect` / `AdminSwitch`；③搜索框由 `TOOL_SEARCH_VISIBLE` 常量门控、state 与回调仍在；④右栏平铺与按组全选接线；⑤3 键双语镜像 + 双花括号 + 3 个已删键确不存在。

**净行数变化**（`wc -l` 口径）：`PiAgentsTab.tsx` 649 → **569** 行（−80）；`AdminGroupCategoryNav.tsx` **96** 行（措辞调整未改行数）；`admin-pi-agents-tool-picker.test.ts` 76 → **83** 行。

**i18n 相对 HEAD 的净变化**：`git diff -U0 -- src/shared/i18n/zh-CN.ts` 实测 **+4 行 / 0 删除**（`groupSelected` / `groupSelectAll` / `groupClearAll` / `toolsEmpty`），`en.ts` 同。上一轮加的 `multiSelect` / `multiSelectHint` / `selectCategory` 从未进入 HEAD，本轮删除后相对 HEAD 等于「从一开始就没加过」。

> 这是**第三轮当时的测量**，已被第四轮取代：第四轮加回 `selectCategory`、并改写 `toolsHint` 中英各 1 行，最终值见下方「第四轮」小节（5 个新键为 +5/0，整文件 zh 113+/20−、en 111+/18−）。

**第三轮复验（只读探针，未跑门禁）**：

- `src/` 内 `multiSelect` / `selectGroupAnchor` / `activeGroupKey` / `expandedCategory` / `visibleTools` / `openToolCategory` / `selectToolCategory` 全部 0 命中（仅剩 `BookChapterApp` 的既有 `expandedCategoryKey`、`SiteHeader.astro` 的既有 `activeGroupKey`，属无关命名）。
- 三个文件经 TypeScript 解析器 `createSourceFile` 语法校验：0 errors。
- `AdminGroupTree.tsx` 与 8 个既有消费者 `git diff --stat` 仍为空（隔离未被第三轮破坏）。

---

### 第四轮：右栏改为「按选中分类加载」，默认不加载（2026-11-26）

**需求原文**：「右则加数据，不是把全部加载。默认不加载，只有点击选中这分组，则在右侧加载该分组的数据。」

即第三轮的「右栏按分类分节一次性平铺全部」被推翻，改为**单分组视图**：默认右栏空态，点左栏哪个分类就只渲染那个分类的成员。

**改动清单**：

| 改动 | 位置 | 说明 |
|---|---|---|
| `resetToolNav` 不再预选首个分类 | 原取 `orderedCategories(...)[0]` | 改 `setActiveCategory(null)`，右栏保持空态 |
| `selectCategoryAnchor` → `selectCategory` | 回调 | 删掉 `scrollIntoView` 定位（只有一个分组，无处可滚） |
| 删 `registerSection` / `sectionRefs` / `useRef` | state 与回调 | 锚点滚动整套下线 |
| 新增 `activeGroup` useMemo | 渲染前 | `treeGroups.find(g => g.key === activeCategory) ?? null` |
| `ToolPickerAllGroups` → `ToolPickerGroup` | 右栏组件 | 入参从 `groups[]` 收敛为 `group \| null`；删 `nonEmptyGroups` 遍历与 `registerSection` 转发 |
| 新增两个空态分支 | `ToolPickerGroup` | `group === null` → `pi.agents.selectCategory`；`leaves.length === 0` → `pi.tools.emptyCategory`（复用既有键，不新增重复键） |
| i18n 新增 `selectCategory` | 双语各 1 键 | 第三轮删过、本轮因空态需要重新加回 |

**i18n 相对 HEAD 净变化**：`git diff -U0` 实测 5 个新键为 **+5 行 / 0 删除**（`toolsEmpty` / `groupSelected` / `groupSelectAll` / `groupClearAll` / `selectCategory`）；同批改写 `toolsHint` 中英各 1 行，所以整文件 diff 含删除（zh 113+/20−、en 111+/18−）。两份语言文件 `pi.agents` 段各 **30 个顶层键**、零重复。

**一处自查发现的重复键**：初版给空分类态新增了 `pi.agents.groupEmpty`，文案与既有 `pi.tools.emptyCategory`（「该分类下没有工具。」/「No tools in this category.」）逐字相同。SM 单一真源原则下删掉自造键、复用既有键。**规则：新增 i18n 键前先在两份语言文件里 grep 同义文案，文案相同就复用，别按命名空间各留一份。**

**保留不动**：`AdminGroupCategoryNav.tsx`（零改动）、`ToolMemberRow`、`toggleGroupAll`、`TOOL_SEARCH_VISIBLE` 门控、`treeGroups` / `matchesSearch` / `orderedCategories`。

**测试改写**：6 个 `it`，`grep -qF` 逐条对照过真实源码。第 4 个 `it` 专门锁新形态：断言 `setActiveCategory(null)` 存在、`ToolPickerAllGroups` / `nonEmptyGroups` / `registerSection` / `sectionRefs` / `scrollIntoView` 全部不存在。i18n `it` 里判断「`pi.agents` 段不含 `groupEmpty`」用切片——`book-info` / `ming-ci` 等模块本来就有各自的 `groupEmpty` 键，全文件 grep 会误报。

**行数变化**（`wc -l` 口径）：会话起点 649 → **574** 行（净 −75）；测试 83 → **115** 行。574 为分组树完成时的值，弹层宽度调整后现 589。

**第四轮复验（只读探针，未跑门禁）**：

- 29 条源码断言逐条 `grep -qF` 对照实测，全部命中。
- `PiAgentsTab.tsx` / 测试文件 TypeScript 解析器语法校验 0 error。
- 隔离仍成立：`AdminGroupTree.tsx` 与 8 个既有消费者 `git diff --stat` 为空。
- `pi.agents` 段双语各 30 个顶层键、零重复键。
