import type {ReactNode} from "react";

import {EDITOR_TOOLBAR_ACTIONS, type EditorToolbarAction} from "@/client/markdownActions";
import {useTranslation} from "@/client/i18n";

interface Props {
  onAction: (action: EditorToolbarAction) => void;
  /**
   * 追加在共享动作（末位是「自动链接」）之后的额外控件，与内置按钮同排同款。
   * 标注标记（方剂/中药…）由此并入主工具栏，不再自起一排（ADR-0086）。
   */
  children?: ReactNode;
}

/**
 * 一个工具栏，由共享动作列表拼成。
 *
 * 可视化编辑器保留 Quill 自己的工具栏，因为图片与视频插入归它所有；本组件
 * 给 Markdown 编辑器同一套词汇（粗体、斜体、引用、列表、代码、链接、标题）。
 * 同样的动作、同样的标签，无重复标记，Markdown 也不绕道 HTML。
 *
 * 标题原是下拉（H1–H6 收进一个 `<select>`），但选中的级别在重开编辑器后即丢，
 * 要回显就得加跨会话的状态维护——为一处视觉细节引入持久化，不值。改成 H1–H6
 * 六个平铺按钮（在「加粗」之前）：级别写在按钮脸上、无需任何状态即可读，点了
 * 就给光标所在行套级别，无状态可丢。
 */
export default function EditorFormatToolbar({onAction, children}: Props) {
  const {t} = useTranslation();
  return (
    <div
      className="mb-3 flex flex-wrap items-center gap-1 rounded-[10px] border bg-muted/40 p-1.5"
      role="toolbar"
    >
      {EDITOR_TOOLBAR_ACTIONS.map((item) => {
        if ('heading' in item) {
          // 标题平铺成 H1–H6 六个按钮（在后续「加粗」等之前）。可见文本用语言
          // 中立的短记法 H<level>；aria-label / title 仍用本地化的「N 级标题」，
          // 屏幕阅读器读到的是语义而非缩写。
          return item.options.map((opt) => (
            <button
              aria-label={t(opt.labelKey)}
              className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-background hover:text-foreground"
              key={`heading-${opt.level}`}
              onClick={() => onAction(`header-${opt.level}` as EditorToolbarAction)}
              onMouseDown={(event) => event.preventDefault()}
              title={t(opt.labelKey)}
              type="button"
            >
              H{opt.level}
            </button>
          ));
        }
        const {action, labelKey} = item;
        return (
          <button
            aria-label={t(labelKey)}
            className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-background hover:text-foreground"
            key={action}
            onClick={() => onAction(action)}
            onMouseDown={(event) => event.preventDefault()}
            title={t(labelKey)}
            type="button"
          >
            {t(labelKey)}
          </button>
        );
      })}
      {children}
    </div>
  );
}
