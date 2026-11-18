import type {Html, Parent} from "mdast";
import {visit} from "unist-util-visit";

/**
 * 把 Markdown 里的原始 HTML 节点还原成可见文本，等价于 react-markdown 的 skipHtml。
 *
 * @uiw/react-markdown-preview 5.x 固定把 rehype-raw 放进 rehypePlugins，props 关不掉。
 * AI 回复里的 `<script>` / `<iframe>` 不能变成可执行 DOM，所以给对话渲染单独挂这个
 * remark 插件：围栏代码块里的 `<` 不是 html 节点，不受影响。
 */
export default function remarkNoRawHtml() {
  return (tree: Parent) => {
    visit(tree, "html", (node: Html, index, parent) => {
      if (!parent || index === undefined || index === null) return;
      parent.children[index] = {type: "text", value: node.value};
    });
  };
}
