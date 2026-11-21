/**
 * 笔记标签徽章（ADR-0086）。按标签名取稳定色相（`tagTone`），可选带移除按钮——
 * 笔记编辑器里点 × 摘标签，左栏列表只展示不可移除。消除「id→字典→彩色 Badge」
 * 在编辑器与左栏两处的重复渲染。
 */

import {X} from "lucide-react";

import {Badge} from "@/components/ui/badge";
import {cn} from "@/lib/utils";

import {tagTone} from "./piTagColors";

interface Props {
  name: string;
  className?: string;
  /** 传入即渲染移除按钮（如编辑器里摘标签）。 */
  onRemove?: () => void;
  /** 移除按钮的无障碍名称。 */
  removeLabel?: string;
}

export function PiTagBadge({name, className, onRemove, removeLabel}: Props) {
  return (
    <Badge className={cn(tagTone(name).badge, onRemove && "gap-1 pr-1", className)}>
      {name}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel}
          className="rounded-sm opacity-70 transition-opacity hover:opacity-100"
        >
          <X className="size-3" />
        </button>
      )}
    </Badge>
  );
}
