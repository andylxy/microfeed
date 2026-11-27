/**
 * 门禁：禁止 React 组件走 Astro 的 SSR 预渲染路径。
 *
 * 背景（2026-11-26 双 react 实例崩溃、2026-11-19 hydration 不匹配，同一根因）
 * ---------------------------------------------------------------------------
 * `@astrojs/react` 同时提供 `dist/client.js`（`createRoot`，所有岛屿必需）与
 * `dist/server.js`（第 3 行顶层 `import ReactDOM from "react-dom/server"`）。只要
 * `integrations: [react()]` 在，Astro 就注册渲染器，`server.js` 会被 Vite 依赖发现
 * 扫进 `.vite/deps_ssr/`（实测 1842 文件 / 45MB / 860 条目），里面有一份预打包的
 * `react.js` + `react-dom_server.js`。
 *
 * 此时若某个 `.tsx` 组件被 SSR 预渲染，它的 react import 走 `node_modules/react/cjs/*`
 * 源码，而 `react-dom/server` 走 `deps_ssr/` 副本 —— 两份 React 实例并存，
 * `ReactCurrentDispatcher.current` 为 null，报：
 *
 *   Warning: Invalid hook call. Hooks can only be called inside of the body of a
 *   function component...
 *   TypeError: Cannot read properties of null (reading 'useState')
 *
 * 反过来，若组件被 SSR 与 CSR 各渲染一次且两侧输出不一致（如 SSR 环境读不到
 * localStorage 而回落到 `en`），则报 hydration 属性/内容不匹配。
 *
 * 因此本项目的约定是：**React 组件一律 `client:only="react"`，跳过 SSR**。后台是
 * 纯客户端 SPA，React SSR 零使用；唯一仍在用的 SSR 是 Astro 自身在 `.astro`
 * frontmatter 里跑 server 代码出 HTML，那是站点地基、不受本规则影响。
 *
 * 历史教训：2026-09-15 的 `4913a88` 把 5 个 sidebar 从 `client:load` 迁到
 * `client:only`，**但同一次提交漏了 `Toaster` 与 `AdminThemeMenu`**，两条漏网之鱼
 * 一直留到 2026-11-26 才暴露成崩溃。人工逐处迁移、无门禁兜底，就是这问题反复
 * 出现的成因；本脚本补上这个口子。
 *
 * 规则：
 *   REACT-SSR-001  从 `.tsx` 导入的组件在模板里使用时必须带 `client:only`；
 *                  缺失即视为 SSR 预渲染（Astro 对无指令的框架组件默认走 SSR）。
 *   REACT-SSR-002  禁止 `client:load` / `client:idle` / `client:visible` /
 *                  `client:media` —— 这四条都会做 SSR 预渲染。
 *
 * 排除：
 *   - `.astro` 组件（走 Astro 侧渲染，与 React 渲染器无关）；
 *   - 模板里的 `{/* ... *​/}` 与 `<!-- ... -->` 注释（注释里提到指令名不算违规）；
 *   - frontmatter 里的 `//` 与块注释。
 *
 * 用 `yarn ssr:check` 运行。存在任何违规即以非零状态退出。
 */
import {existsSync, readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {report, finish, walk, violationCount} from "./gate-utils";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceRoot = path.join(repositoryRoot, "src");

/** 会做 SSR 预渲染的指令；`client:only` 是唯一放行的。 */
const SSR_DIRECTIVES = ["client:load", "client:idle", "client:visible", "client:media"];

/** 组件查找后缀：`.tsx` 才受本门禁约束。 */
const TSX_SUFFIXES = [".tsx", "/index.tsx"];

/** 把 `src/` 相对路径解析成绝对路径候选，用于判断一条 import 是否指向 `.tsx`。 */
function resolveTsxImport(from: string, importPath: string): boolean {
  let base: string;
  if (importPath.startsWith("@/")) {
    base = path.join(sourceRoot, importPath.slice(2));
  } else if (importPath.startsWith(".")) {
    base = path.resolve(path.dirname(from), importPath);
  } else {
    return false;
  }
  return TSX_SUFFIXES.some((suffix) => existsSync(base + suffix));
}

/**
 * 去掉注释，保留换行以维持行号。只处理 Astro 模板里会出现的三种注释形态：
 * frontmatter 的 `//` 与块注释、模板的 `{/* *​/}`、HTML 的 `<!-- -->`。
 */
function stripComments(source: string): string {
  const blank = (text: string): string => text.replace(/[^\n]/gu, " ");
  return source
    // 模板注释 {/* ... */}
    .replace(/\{\/\*[\s\S]*?\*\/\}/gu, blank)
    // HTML 注释 <!-- ... -->
    .replace(/<!--[\s\S]*?-->/gu, blank)
    // frontmatter 与脚本里的行注释
    .replace(/(^|[^:])\/\/[^\n]*/gu, (m, p1: string) => p1 + blank(m.slice(p1.length)))
    // 块注释 /* ... */（避开上面已处理的 {/*）
    .replace(/(?<!\{)\/\*[\s\S]*?\*\//gu, blank);
}

/** frontmatter 区间：首个 `---` 到下一个行首 `---`。返回 [正文起点, 正文终点]。 */
function frontmatterRange(source: string): [number, number] {
  if (!source.startsWith("---")) return [0, 0];
  const end = source.indexOf("\n---", 3);
  return end < 0 ? [0, 0] : [0, end + 4];
}

/** 收集 frontmatter 里指向 `.tsx` 的组件导入名。 */
function collectTsxImports(file: string, frontmatter: string): Set<string> {
  const names = new Set<string>();
  const importPattern = /import\s+(?:(\w+)\s*,?\s*)?(?:\{([^}]+)\})?\s*from\s*["']([^"']+)["']/gu;
  let match: RegExpExecArray | null;
  while ((match = importPattern.exec(frontmatter)) !== null) {
    const defaultName = match[1];
    const namedBlock = match[2];
    const importPath = match[3];
    if (!resolveTsxImport(file, importPath)) continue;
    if (defaultName) names.add(defaultName);
    if (namedBlock) {
      for (const part of namedBlock.split(",")) {
        // 兼容 `Foo as Bar`，取本地绑定名。
        const local = part.trim().split(/\s+as\s+/u).pop()?.trim();
        if (local && /^[A-Z]/u.test(local)) names.add(local);
      }
    }
  }
  return names;
}

/**
 * 从 `start` 处的 `<` 开始，扫到本标签的 `>`，期间正确跳过引号内的 `>`。
 * 返回标签文本与结束下标；找不到闭合返回 null。
 */
function readTag(text: string, start: number): {tag: string; end: number} | null {
  let quote: string | null = null;
  let braceDepth = 0;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    // 属性值里的 `{{...}}` 表达式可能含 `>`
    if (ch === "{") {
      braceDepth++;
      continue;
    }
    if (ch === "}") {
      if (braceDepth > 0) braceDepth--;
      continue;
    }
    if (ch === ">" && braceDepth === 0) {
      return {tag: text.slice(start, i + 1), end: i + 1};
    }
  }
  return null;
}

interface Violation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

const violations: Violation[] = [];

function lineOf(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) {
    if (source[i] === "\n") line++;
  }
  return line;
}

const astroFiles = walk(sourceRoot, (name) => name.endsWith(".astro"));

for (const file of astroFiles) {
  const raw = readFileSync(file, "utf8");
  const relative = path.relative(repositoryRoot, file).replace(/\\/gu, "/");
  const [fmStart, fmEnd] = frontmatterRange(raw);
  const frontmatter = raw.slice(fmStart, fmEnd);
  // 注释在原文上抹掉，行号才不会漂移。
  const cleaned = stripComments(raw);
  const template = cleaned.slice(fmEnd);

  // REACT-SSR-002：任何会做 SSR 预渲染的指令。
  for (const directive of SSR_DIRECTIVES) {
    let from = 0;
    for (;;) {
      const at = cleaned.indexOf(directive, from);
      if (at < 0) break;
      // `client:load` 不应命中 `client:loading` 这类更长标识符。
      const after = cleaned[at + directive.length] ?? "";
      if (!/[a-zA-Z-]/u.test(after)) {
        violations.push({
          file: relative,
          line: lineOf(cleaned, at),
          rule: "REACT-SSR-002",
          message:
            `${directive} 会做 SSR 预渲染，与 .vite/deps_ssr 的 react-dom/server ` +
            `混用两份 react 实例（Invalid hook call）；改用 client:only="react"`,
        });
      }
      from = at + directive.length;
    }
  }

  // REACT-SSR-001：从 .tsx 导入却在模板里无 client 指令。
  const tsxNames = collectTsxImports(file, frontmatter);
  for (const name of tsxNames) {
    const pattern = new RegExp(`<${name}(?=[\\s/>])`, "gu");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(template)) !== null) {
      const absoluteIndex = fmEnd + match.index;
      const tag = readTag(template, match.index);
      if (!tag) continue;
      if (/client:/u.test(tag.tag)) continue;
      violations.push({
        file: relative,
        line: lineOf(cleaned, absoluteIndex),
        rule: "REACT-SSR-001",
        message:
          `<${name}> 来自 .tsx 却没有任何 client 指令，Astro 会走 SSR 预渲染；` +
          `加 client:only="react"`,
      });
    }
  }
}

for (const v of violations) report(v.file, v.rule, v.message, v.line);

finish("react ssr guard");

if (violationCount() === 0) {
  console.log(
    `OK: ${astroFiles.length} 个 .astro 文件，无 .tsx 组件走 SSR 预渲染，` +
      `无 client:load/idle/visible/media。`,
  );
}
