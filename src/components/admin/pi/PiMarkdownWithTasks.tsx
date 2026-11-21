/**
 * Pi 笔记预览态 Markdown（ADR-0085）：1:1 移植 talorys `Markdown.tsx` 的任务勾选。
 *
 * 与共享 `AdminMarkdownPreview` 隔离：那是只读详情预览，这里是编辑器预览态，
 * 任务列表的 [ ] 可点击切换并回写正文。包装项目直接依赖 `@uiw/react-markdown-preview`
 * （它默认带 remark-gfm），通过 components 给任务 li 挂点击。skipHtml 保持安全渲染。
 */

import {useMemo} from "react";

import MarkdownPreview, {type MarkdownPreviewProps} from "@uiw/react-markdown-preview";

import {useTranslation} from "@/client/i18n";
import {useColorMode} from "@/client/useColorMode";
import remarkNoIndentedCode from "@/components/admin/shared/AdminMarkdownEditor/remarkNoIndentedCode";
import remarkNoRawHtml from "@/components/admin/shared/AdminMarkdownEditor/remarkNoRawHtml";
import {Input} from "@/components/ui/input";

type Components = NonNullable<MarkdownPreviewProps["components"]>;

/** 任务 li 点击回调：line 是 0-based 源码行号，供 toggleTaskLine 定位。 */
function taskComponents(onToggleTask: (line: number) => void, labels: {markDone: string; markNotDone: string}): Components {
  return {
    // talorys Markdown.tsx:35-49 的安全基线：链接新标签打开且禁 referrer，屏蔽远端图。
    a: ({href, children}) => (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
    ),
    img: ({alt}) => <span className="text-muted-foreground">[image: {alt}]</span>,
    input: ({checked, type}) =>
      type === "checkbox" ? (
        <Input
          type="checkbox" checked={!!checked} readOnly
          aria-label={checked ? labels.markNotDone : labels.markDone}
          className="size-3.5 h-auto w-auto border-0 bg-transparent p-0 shadow-none accent-primary"
        />
      ) : null,
    li: ({node, className, children}) => {
      const line = (node?.position?.start.line ?? 0) - 1;
      const isTask = className?.includes("task-list-item");
      const done = isTask && node?.children.some(
        (child) => child.type === "element" && child.tagName === "input" &&
          (child.properties as Record<string, unknown> | undefined)?.checked,
      );
      return (
        <li
          className={`${className ?? ""}${done ? " task-done" : ""}`}
          onClick={isTask ? (e) => {
            const target = e.target as HTMLElement;
            if (target.tagName === "INPUT" && target.closest("li") === e.currentTarget) onToggleTask(line);
          } : undefined}
        >
          {children}
        </li>
      );
    },
  };
}

interface Props {
  source: string;
  onToggleTask: (line: number) => void;
  className?: string;
}

export function PiMarkdownWithTasks({source, onToggleTask, className}: Props) {
  const colorMode = useColorMode();
  const {t} = useTranslation();
  const labels = useMemo(() => ({
    markDone: t("pi.notes.markDone"),
    markNotDone: t("pi.notes.markNotDone"),
  }), [t]);
  const components = useMemo(() => taskComponents(onToggleTask, labels), [onToggleTask, labels]);
  return (
    <div
      className={`w-full min-w-0 max-w-full overflow-x-auto break-words [&_.wmde-markdown]:min-w-0 [&_.wmde-markdown]:max-w-full [&_.wmde-markdown]:overflow-x-auto [&_.wmde-markdown]:break-words [&_.wmde-markdown_pre_code]:whitespace-pre-wrap! [&_img]:max-w-full [&_pre]:min-w-0 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_table]:min-w-0 [&_table]:max-w-full [&_table]:overflow-x-auto ${className ?? ""}`}
    >
      <MarkdownPreview
        source={source}
        components={components}
        remarkPlugins={[remarkNoIndentedCode, remarkNoRawHtml]}
        wrapperElement={colorMode ? {"data-color-mode": colorMode} : undefined}
      />
    </div>
  );
}
