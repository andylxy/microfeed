"use client";

import type {ReactNode} from "react";

import {cn} from "@/lib/utils";

/**
 * 页面/分区头部：标题 + 描述 + 右侧操作区。
 * 用于各 tab 顶部，统一标题层级与操作按钮位置。
 *
 * `titleClassName` 供单页覆盖标题字号：默认 `text-xl`，Pi 记忆页按 talorys
 * `ui/index.tsx:125` 的 `text-2xl` 传入覆盖值，其余页面不受影响。
 */
export function PageHeader({
  title,
  description,
  action,
  className,
  titleClassName,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
  titleClassName?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-end justify-between gap-3 pb-4", className)}>
      <div className="grid min-w-0 gap-1">
        <h2 className={cn("text-xl font-semibold tracking-tight", titleClassName)}>{title}</h2>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}
