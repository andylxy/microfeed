/**
 * 分类目录控件（分组树的纯分类形态，用户 2026-11-26）。
 *
 * 与 `AdminGroupTree` 并列的独立控件：它这里没有层级、没有展开箭头、没有成员行、
 * 没有嵌套，只有一列可点的分类。独立成文件，是为了让 `AdminGroupTree` 保持零改动
 * ——它被 9 个文件 import（基线 7 个，本次工作区再引入 2 个），任何分支插入都会
 * 同时改动这些文件的渲染路径，兼容性只能靠「默认值不变」的约定维系；独立成组件后
 * 那些文件根本不经过本文件。
 *
 * 行样式从 `PermissionTreeNode` 具名导入（`TREE_ROW_CLASS` / `TREE_ROW_SELECTED_CLASS`
 * / `TreeBadge`），不复制常量，保证与分组树逐像素一致、样式只维护一处。
 *
 * 完全受控：选中项与回调都由调用方持有，本组件不认识任何业务概念。
 */

import type {ReactNode} from "react";

import {ChevronRightIcon} from "lucide-react";

import {
  TREE_ROW_CLASS,
  TREE_ROW_SELECTED_CLASS,
  TreeBadge,
} from "@/components/admin/rbac/PermissionTreeNode";
import {cn} from "@/lib/utils";

/** 一个分类行。`key` 由调用方保证在本次渲染内唯一（用于 `aria-current` 与回调）。 */
export interface AdminCategoryNavItem {
  key: string;
  label: string;
}

interface AdminGroupCategoryNavProps {
  /** 分类清单，按调用方给的顺序渲染；本组件不排序、不分组。 */
  items: readonly AdminCategoryNavItem[];
  /** 当前高亮的分类键；`null` 表示不高亮任何行。 */
  activeKey: string | null;
  /** 点分类行。本组件只回调「点了哪个分类」，滚动等定位由调用方决定。 */
  onSelect: (key: string) => void;
  /** 行尾徽章内容（如「已选 3 / 5」）。不传则不渲染徽章。 */
  badgeOf?: (key: string) => ReactNode;
  /** 不参与选中的总览行（与 `AdminGroupTree` 的 `root` 同视觉）；不传则不渲染。 */
  root?: {label: string; count: number};
}

/**
 * 分类目录：一列分类行，行内可点、可带行尾徽章。
 *
 * 行首留 `size-6` 空占位来替代箭头——与 `AdminGroupTree` 的
 * `PermissionBranchToggle` 同宽，分类名的纵向位置与分组树一致。
 */
export function AdminGroupCategoryNav({
  items,
  activeKey,
  onSelect,
  badgeOf,
  root,
}: AdminGroupCategoryNavProps) {
  return (
    <>
      {root && (
        <div className={cn(TREE_ROW_CLASS, "gap-1.5")}>
          <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center">
            <ChevronRightIcon className="size-4 rotate-90 text-muted-foreground" />
          </span>
          <span className="min-w-0 truncate text-sm font-semibold text-foreground">
            {root.label}
          </span>
          <TreeBadge>{root.count}</TreeBadge>
        </div>
      )}
      <ul className="flex flex-col gap-0.5">
        {items.map((item) => (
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
  );
}
