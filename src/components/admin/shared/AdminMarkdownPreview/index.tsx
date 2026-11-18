import {useColorMode} from "@/client/useColorMode";
import MarkdownPreview from "@uiw/react-markdown-preview";
import remarkBreaks from "remark-breaks";
import remarkNoIndentedCode from "@/components/admin/shared/AdminMarkdownEditor/remarkNoIndentedCode";
import remarkNoRawHtml from "@/components/admin/shared/AdminMarkdownEditor/remarkNoRawHtml";

/**
 * 后台只读 Markdown 预览的统一容器。
 *
 * 包装 @uiw/react-markdown-preview，集中解决它两个默认行为导致的横向撑破，
 * 供各模块详情页只读态复用（fang-yao / ming-ci / zhong-yao / book-chapter）：
 *
 * 1. 正文里 4 空格 / tab 缩进的行会被 Markdown 解析成缩进代码块 <pre><code>，
 *    预览库 markdown.css 给 pre > code 设了 white-space:pre（不换行），长段落
 *    会横向撑破容器。remarkNoIndentedCode 把非围栏缩进代码块还原成普通段落，
 *    随正文按容器宽换行（这类缩进属排版，作用等同代码的情况请用围栏 ```）。
 * 2. markdown.css 未分层，Tailwind utilities 在 @layer utilities。CSS 规范里
 *    未分层普通规则优先级高于 @layer 内规则，且压倒 specificity。因此残留的
 *    pre > code 需用 whitespace-pre-wrap!（!important 跨层）才盖得过
 *    white-space:pre。逐层 min-w-0 / max-w-full / overflow-x-auto 再兜底真围栏
 *    代码块与超宽表格：压回容器宽，超长内容在容器内滚动，不撑破页面。
 */

// 逐层约束：根容器与内部 pre/table/img 全部 min-w-0 + max-w-full，超长内容由
// overflow-x-auto 在容器内消化。这套 class 与 AdminMarkdownEditor 编辑态预览同源。
// 卡片态与裸态共用这段约束，只在外层追加各自的边框/底色/字号。
const COMMON_CONSTRAINTS =
  "w-full min-w-0 max-w-full overflow-x-auto break-words [&_.wmde-markdown]:min-w-0 [&_.wmde-markdown]:max-w-full [&_.wmde-markdown]:overflow-x-auto [&_.wmde-markdown]:break-words [&_img]:max-w-full [&_pre]:min-w-0 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_.wmde-markdown_pre_code]:whitespace-pre-wrap! [&_table]:min-w-0 [&_table]:max-w-full [&_table]:overflow-x-auto";
const CONTAINER_CLASS = `${COMMON_CONSTRAINTS} rounded-md border bg-muted/30 p-4 text-sm`;
/** 聊天气泡里的裸渲染：保留逐层防撑破约束，去掉卡片边框/底色/内边距。 */
const BARE_CLASS = `${COMMON_CONSTRAINTS} text-[15px] leading-7`;

export interface AdminMarkdownPreviewProps {
  /** Markdown 源码，原样渲染不改写（$ 标记等原样呈现） */
  source: string;
  /** 附加到外层容器的 class（例如外间距）；逐层约束 class 始终保留 */
  className?: string;
  /** card = 详情页只读卡片（默认）；bare = 对话气泡等无边框容器。 */
  variant?: "card" | "bare";
  /**
   * 把源码里的原始 HTML 还原成可见文本（AI 回复必须开）。
   * 预览库固定带 rehype-raw，没有 props 可以关，改用 remark 插件在解析阶段去掉 html 节点。
   */
  skipHtml?: boolean;
}

export default function AdminMarkdownPreview({
  source,
  className,
  variant = "card",
  skipHtml = false,
}: AdminMarkdownPreviewProps) {
  const colorMode = useColorMode();
  const base = variant === "bare" ? BARE_CLASS : CONTAINER_CLASS;
  const remarkPlugins = skipHtml
    ? [remarkBreaks, remarkNoIndentedCode, remarkNoRawHtml]
    : [remarkBreaks, remarkNoIndentedCode];
  return (
    <div
      className={className ? `${base} ${className}` : base}
    >
      <MarkdownPreview
        remarkPlugins={remarkPlugins}
        source={source}
        wrapperElement={
          colorMode ? {"data-color-mode": colorMode} : undefined
        }
      />
    </div>
  );
}