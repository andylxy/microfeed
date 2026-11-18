"use client";

import {cn} from "@/lib/utils";

/** 一个状态选项：value 用于比较，label 是显示文案，count 可选。 */
export interface StatusTabItem<T extends string> {
  value: T;
  label: string;
  count?: number;
}

/**
 * 分段状态切换器：一排 tab，选中态用 bg-background + shadow。
 * 外层 bg-muted 圆角容器，与 talorys 的 tabs 观感一致但用项目 token。
 * 受控组件：value 与 onValueChange 由调用方持有。
 */
export function StatusTabs<T extends string>({
  items,
  value,
  onValueChange,
  className,
}: {
  items: StatusTabItem<T>[];
  value: T;
  onValueChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={cn("flex gap-1 overflow-x-auto rounded-lg bg-muted p-1", className)}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onValueChange(item.value)}
            className={cn(
              "inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
              active
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span>{item.label}</span>
            {item.count === undefined ? null : (
              <span className="tabular-nums opacity-60">{item.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
