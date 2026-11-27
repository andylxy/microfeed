import {readFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {describe, expect, it} from "vitest";

const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));

async function read(relative: string): Promise<string> {
  return readFile(path.join(repositoryRoot, relative), "utf8");
}

/**
 * Pi agent 工具勾选区的接线（用户 2026-11-26 定的唯一形态）。
 *
 * 形态固定为「左栏只列分类、右栏只渲染当前选中分类的成员」，没有模式开关，右栏默认
 * 不预加载。这一层用源码断言覆盖接线，行为细节交给各组件自己的渲染测试：验的是
 * `PiAgentsTab` 有没有把左栏控件、右栏按选中分类渲染、搜索框处置三处接对。
 */
describe("admin pi agent tool picker — category nav wiring", () => {
  it("renders the category nav as the only left pane control", async () => {
    const tab = await read("src/components/admin/pi/PiAgentsTab.tsx");

    expect(tab).toContain("AdminGroupCategoryNav");
    // 左栏不再有第二个形态：不渲染分组树 JSX、也没有在两者间切换的三元。
    // 只断言 JSX 标签而非标识符——`import type {AdminTreeGroup}` 的模块路径本来就含这串。
    expect(tab).not.toContain("<AdminGroupTree");
    expect(tab).not.toContain("{multiSelect ? (");
    expect(tab).toContain("activeKey={activeCategory}");
    expect(tab).toContain("onSelect={selectCategory}");
  });

  it("has no multi-select toggle left anywhere in the tab", async () => {
    const tab = await read("src/components/admin/pi/PiAgentsTab.tsx");

    expect(tab).not.toContain("multiSelect");
    expect(tab).not.toContain("AdminSwitch");
    expect(tab).toContain("AdminGroupCategoryNav");
  });

  it("hides the tree search box behind a flag without deleting the logic", async () => {
    const tab = await read("src/components/admin/pi/PiAgentsTab.tsx");

    // 隐藏而非删除：渲染门控 + 控件引用 + 关键词 state 与回调都还在
    expect(tab).toContain("const TOOL_SEARCH_VISIBLE: boolean = false;");
    expect(tab).toContain("{TOOL_SEARCH_VISIBLE && (");
    expect(tab).toContain("AdminTreeSearchInput");
    expect(tab).toContain("setToolSearch");
    expect(tab).toContain("value={toolSearch}");
  });

  it("loads nothing into the right pane until a category is picked", async () => {
    const tab = await read("src/components/admin/pi/PiAgentsTab.tsx");

    // 默认不加载：打开弹窗时清空选中，右栏因此落在空态分支
    expect(tab).toContain("setActiveCategory(null)");
    // 右栏只渲染「当前选中的那一个分组」，不再一次平铺全部分类
    expect(tab).toContain("const activeGroup = useMemo(");
    expect(tab).toContain("group={activeGroup}");
    expect(tab).not.toContain("ToolPickerAllGroups");
    expect(tab).not.toContain("nonEmptyGroups");
    // 没有多分节就没有滚动定位，锚点机制一并下线
    expect(tab).not.toContain("registerSection");
    expect(tab).not.toContain("sectionRefs");
    expect(tab).not.toContain("scrollIntoView");
  });

  it("keeps per-group bulk actions in the right pane", async () => {
    const tab = await read("src/components/admin/pi/PiAgentsTab.tsx");

    expect(tab).toContain("ToolPickerGroup");
    expect(tab).toContain("toggleGroupAll");
    expect(tab).toContain("pi.agents.groupClearAll");
    expect(tab).toContain("pi.agents.groupSelectAll");
    // 全选只动本组：按 id 过滤，不清空整个 toolNames
    expect(tab).toContain("!ids.includes(name)");
    // 右栏两个空态各自有文案：未选分类用 agents 专有引导，选中但分类为空复用 pi.tools 既有键
    expect(tab).toContain("pi.agents.selectCategory");
    expect(tab).toContain("pi.tools.emptyCategory");
  });

  it("keeps the five keys mirrored in both languages", async () => {
    const [zh, en] = await Promise.all([
      read("src/shared/i18n/zh-CN.ts"),
      read("src/shared/i18n/en.ts"),
    ]);
    const keys = [
      "toolsEmpty:",
      "groupSelected:",
      "groupSelectAll:",
      "groupClearAll:",
      "selectCategory:",
    ];
    for (const key of keys) {
      expect(zh, `zh-CN missing ${key}`).toContain(key);
      expect(en, `en missing ${key}`).toContain(key);
    }
    // 占位符必须是双花括号，单花括号运行时不会替换
    expect(zh).toContain("已选 {{selected}} / {{total}}");
    expect(en).toContain("{{selected}} of {{total}} selected");
    // 模式开关已删除，它的两个键一并清掉
    for (const key of ["multiSelect:", "multiSelectHint:"]) {
      expect(zh, `zh-CN still has ${key}`).not.toContain(key);
      expect(en, `en still has ${key}`).not.toContain(key);
    }
    // 空分类文案复用 pi.tools 既有键，不新增重复键。
    // 只截 `pi.agents` 这一段判断——book-info / ming-ci 等模块本来就有各自的 groupEmpty 键。
    const agentsSlice = (source: string) =>
      source.slice(source.indexOf("agents: {"), source.indexOf("      empty:", source.indexOf("agents: {")));
    expect(agentsSlice(zh)).toContain("selectCategory:");
    expect(agentsSlice(en)).toContain("selectCategory:");
    expect(agentsSlice(zh)).not.toContain("groupEmpty:");
    expect(agentsSlice(en)).not.toContain("groupEmpty:");
  });
});
