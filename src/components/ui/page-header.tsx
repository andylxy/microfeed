"use client";

import type {ReactNode} from "react";

import {cn} from "@/lib/utils";

/**
 * 页面/分区头部：标题 + 描述 + 右侧操作区。
 * 用于各 tab 顶部，统一标题层级与操作按钮位置。
 */
export function PageHeader({
  title,
  description,
  action,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-end justify-between gap-3 pb-4", className)}>
      <div className="grid min-w-0 gap-1">
        <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}
