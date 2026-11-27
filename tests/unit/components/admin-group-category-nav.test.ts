import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {describe, expect, it, vi} from "vitest";

import {
  AdminGroupCategoryNav,
  type AdminCategoryNavItem,
} from "@/components/admin/shared/AdminGroupCategoryNav";

// 环境说明：单元测试跑在 node（无 jsdom），组件经 renderToStaticMarkup 静态渲染。
// 静态渲染不派发点击，这里只验「渲染了什么」与受控属性；回调触发留给页面层。
// 本组件的核心约定是「只列分类、不列成员、不带展开箭头」——纯分类形态与分组树的
// 形态差异就是它存在的理由，所以断言围绕这三条差异写。

const items: AdminCategoryNavItem[] = [
  {key: "time", label: "Time"},
  {key: "catalog", label: "Catalog"},
];

function render(options?: {
  activeKey?: string | null;
  badgeOf?: (key: string) => React.ReactNode;
  root?: {label: string; count: number};
  list?: readonly AdminCategoryNavItem[];
}) {
  return renderToStaticMarkup(
    React.createElement(AdminGroupCategoryNav, {
      activeKey: options?.activeKey ?? null,
      items: options?.list ?? items,
      onSelect: vi.fn(),
      ...(options?.badgeOf ? {badgeOf: options.badgeOf} : {}),
      ...(options?.root ? {root: options.root} : {}),
    }),
  );
}

describe("AdminGroupCategoryNav — category-only shape", () => {
  it("renders every category label and no member rows", () => {
    const html = render();
    expect(html).toContain("Time");
    expect(html).toContain("Catalog");
    // 成员行是分组树叶子的专有排版（LEAF_ROW_CLASS），本控件不应出现
    expect(html).not.toContain("w-full rounded-[10px] px-3 py-2");
  });

  it("has no expand toggle — the row lead is a blank size-6 spacer", () => {
    const html = render();
    expect(html).not.toContain("aria-expanded");
    expect(html).toContain('aria-hidden="true" class="size-6 shrink-0"');
  });

  it("omits the badge when badgeOf is not given, renders it when given", () => {
    expect(render()).not.toContain("rounded-full bg-muted");
    const withBadge = render({badgeOf: (key) => `picked:${key}`});
    expect(withBadge).toContain("rounded-full bg-muted");
    expect(withBadge).toContain("picked:time");
  });

  it("marks only the active row with aria-current and the selected classes", () => {
    const html = render({activeKey: "catalog"});
    expect(html).toContain('aria-current="true"');
    expect(html).toContain("bg-primary/10 ring-1 ring-inset ring-primary/20");
    // 两行里只有一行是当前行
    expect(html.match(/aria-current="true"/gu)).toHaveLength(1);
  });

  it("renders the overview root row only when root is provided", () => {
    expect(render()).not.toContain("All tools");
    const withRoot = render({root: {label: "All tools", count: 21}});
    expect(withRoot).toContain("All tools");
    expect(withRoot).toContain("21");
  });

  it("keeps every row as a non-submitting button", () => {
    const html = render();
    expect(html.match(/type="button"/gu)).toHaveLength(items.length);
    expect(html).not.toContain('type="submit"');
  });
});
