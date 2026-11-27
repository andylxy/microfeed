/**
 * Pi 工具连接配置清单门禁（ADR-0104）。
 *
 * 背景：`defineTool` 的 ToolRegistration 没有自定义字段，所以「某个工具需要哪些外部连接
 * 配置（key / url / headers）」只能在同一份外围清单 `PI_TOOL_CONFIG_REQUIREMENTS` 里声明。
 * 清单一旦与工具集脱节，管理页就会静默少区块：只有声明过的工具显示配置项，其余工具详情
 * 页一片空白，看上去像功能缺失。
 *
 * 本门禁把「清单 ↔ 工具集 ↔ 消费端」三方对齐，四条规则：
 *
 *   - PITOOLCFG-001  `PI_TOOL_NAMES` 里的工具未在配置清单登记（新增工具漏登记）。
 *   - PITOOLCFG-002  配置清单登记了 `PI_TOOL_NAMES` 之外的名字（改/删工具后残留）。
 *   - PITOOLCFG-003  `piToolMeta()`（builder 全集）与 `PI_TOOL_NAMES` 不一致（builder 缺失）。
 *   - PITOOLCFG-004  声明了某类配置（`key` / `url` 为 `true`、`headers` 不为 `false`），但工具
 *                    源码里没有对应消费：url 查 `readToolBaseUrl`、headers 查
 *                    `readToolRequestHeaders`、key 查 `resolvedKeys[`（ADR-0105 D1 注入明文后
 *                    不再由 execute 解密）。「声明了」不等于「有消费端」。
 *   - PITOOLCFG-005  管理页按 `needsX` 条件隐藏 key / url / headers 输入位置（用户
 *                    2026-11-27「结构统一」明令：22 个工具都要有同构的三类控件）。
 *   - PITOOLCFG-006  工具模板的「带外部配置的工具骨架」必须把规范落成代码（默认 url
 *                    常量 / db 空回落三元 / new URL+searchParams / key·headers 消费），
 *                    防「只在说明段讲规则、示例还是老两段」（用户 2026-11-27 打回）。
 *   - PITOOLCFG-007  已声明外部配置的存量工具必须按规范实现（默认 url 常量 / db 优先
 *                    回落 / new URL 拼参 / key·headers 消费）；内部工具（{}）不检查。
 *                    「已符合」由门禁判定，不靠人工口头报完成。
 *   - PITOOLCFG-008  每个对话 builder 必须挂 `.config = {}`（ADR-0105 派生表的静态兜底；
 *                    派生后 001/002 恒真，本条补漏挂检测力）。
 *   - PITOOLCFG-009  `.config` 的**三属性齐全**、**值形状**与**挂载归属**（ADR-0106）：三个键
 *                    key / url / headers 一个都不能省（`false` 也要写出来），key 与 url 只接受
 *                    `true` / `false`，headers 只接受 `false` / `"optional"` / `"required"`；
 *                    且 `.config` 左侧必须是 `CONVERSATION_BUILDERS` 里登记的那个 builder。
 *                    008 只验「有这个赋值」，漏写的属性、拼错的键名、挂错的 builder 都过得了它。
 *   - PITOOLCFG-010  每个工具文件的 ENDPOINT 标准常量：标准名（禁个性名如 OPEN_METEO_ENDPOINT）。
 *                    `url: true` 必须是代码行 `const ENDPOINT = "https://…"`；`url: false` 必须
 *                    是注释占位 `ENDPOINT = ""`，声明「不连外部端点」，否则与漏写不可区分
 *                    （`noUnusedLocals` 下空串代码常量报 TS6133，故用注释占位）。
 *
 * 规则 001/002 类型系统（`Record<PiToolName, …>`）已能拦住，本门禁兜运行时与 `as any`
 * 绕过；003/004/005/006/007/008 类型系统管不到，是本门禁的主要价值。
 *
 * 用 `yarn pi:config-check` 运行；`yarn dev` 启动前会自动跑一次。
 */
import {readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {finish, report, violationCount, walk} from "./gate-utils";
import {
  PI_TOOL_CONFIG_REQUIREMENTS,
  PI_TOOL_NAMES,
  hasExternalToolConfig,
  piToolMeta,
} from "../src/server/pi/tools/registry";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const toolsRoot = path.join(repositoryRoot, "src", "server", "pi", "tools");
const REGISTRY_FILE = path.join(toolsRoot, "registry.ts");
const TOOLS_TAB_FILE = path.join(repositoryRoot, "src", "components", "admin", "pi", "PiToolsTab.tsx");
const TEMPLATE_FILE = path.join(repositoryRoot, "docs", "pi", "pi-tool-template.md");

/**
 * 配置类型 → 工具源码里必须出现的消费判定（ADR-0105 D3）。
 *
 * key 改为「从注入的 resolvedKeys 取值」：三种命名形态（`ctx.resolvedKeys[`、
 * `context.resolvedKeys[`、先解构 `const {resolvedKeys} = ctx` 再 `resolvedKeys[`）都落在
 * `resolvedKeys[` 这一形态上。判定前先用 {@link codeLines} 滤掉整行注释，否则注释里提一句
 * `resolvedKeys[` 就会被误判成有消费端。url / headers 保持读库函数（本次改造只动 key）。
 */
const CONSUMER_BY_CONFIG = {
  key: /\bresolvedKeys\s*\[/u,
  url: /readToolBaseUrl/u,
  headers: /readToolRequestHeaders/u,
} as const;

/**
 * 取源码里的「代码行」：剔掉整行注释（`//`、`/*`、` * ` 开头）。
 *
 * 不做全文注释剥离——URL 字符串字面量里的 `//` 会被误当注释起点，把后面的代码一起吃掉。
 * 整行过滤已覆盖「写一行注释假装有消费端 / 假装挂了 .config」这一类误判。
 */
function codeLines(text: string): string[] {
  return text.split("\n").filter((line) => {
    const trimmed = line.trim();
    return !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*");
  });
}

/**
 * 工具名 → 定义它的工具源文件（registry.ts 与 shared.ts 不含 builder，排除）。
 *
 * 用「文件里出现这个工具名 + 调了 `defineTool(`」定位，不匹配 `name: "xxx"` 字面量：
 * builder 可以写 `name: TOOL_NAME`（工具内多处读库也要用同一个名字常量），按字面量匹配
 * 会把这种写法误判成「找不到定义文件」。只收含 `defineTool(` 的文件，避免「工具名在别的
 * 文件里被提一句」时把那个文件当成定义处。
 */
function filesDefiningTool(name: string): string[] {
  const pattern = new RegExp(`\\b${name}\\b`, "u");
  return walk(toolsRoot, (file) => file.endsWith(".ts"))
    .filter((file) => file !== REGISTRY_FILE && !file.endsWith("shared.ts"))
    .filter((file) => {
      const text = readFileSync(file, "utf8");
      return text.includes("defineTool(") && pattern.test(text);
    });
}

const configNames = Object.keys(PI_TOOL_CONFIG_REQUIREMENTS);
const configNameSet = new Set(configNames);
const toolNameSet = new Set<string>(PI_TOOL_NAMES);

// PITOOLCFG-001：工具集里的名字必须都登记。
for (const name of PI_TOOL_NAMES) {
  if (!configNameSet.has(name)) {
    report(
      "src/server/pi/tools/registry.ts",
      "PITOOLCFG-001",
      `工具 "${name}" 未在 PI_TOOL_CONFIG_REQUIREMENTS 登记；无需外部配置也要写一行 {}。`,
    );
  }
}

// PITOOLCFG-002：不得登记工具集之外的名字。
for (const name of configNames) {
  if (!toolNameSet.has(name)) {
    report(
      "src/server/pi/tools/registry.ts",
      "PITOOLCFG-002",
      `PI_TOOL_CONFIG_REQUIREMENTS 登记了不存在的工具 "${name}"。`,
    );
  }
}

// PITOOLCFG-003：builder 全集必须与名单一致（防止 builder 被删而名单未动）。
const metaNames = piToolMeta().map((tool) => tool.name);
const metaNameSet = new Set(metaNames);
for (const name of PI_TOOL_NAMES) {
  if (!metaNameSet.has(name)) {
    report(
      "src/server/pi/tools/registry.ts",
      "PITOOLCFG-003",
      `工具 "${name}" 在 PI_TOOL_NAMES 里但没有对应 builder（buildConversationTools 未装配）。`,
    );
  }
}
for (const name of metaNames) {
  if (!toolNameSet.has(name)) {
    report(
      "src/server/pi/tools/registry.ts",
      "PITOOLCFG-003",
      `builder "${name}" 已装配但不在 PI_TOOL_NAMES 里，管理页与门控都看不到它。`,
    );
  }
}

// PITOOLCFG-004：声明了配置就必须有消费端。
// ADR-0106 起三属性必填，「声明了」= key / url 为 true、headers 不为 false（false 是显式关闭）。
for (const [name, requirement] of Object.entries(PI_TOOL_CONFIG_REQUIREMENTS)) {
  const declared = (["key", "url", "headers"] as const).filter((kind) =>
    kind === "headers" ? requirement.headers !== false : requirement[kind] === true,
  );
  if (declared.length === 0) continue;
  const files = filesDefiningTool(name);
  if (files.length === 0) {
    report(
      "src/server/pi/tools/registry.ts",
      "PITOOLCFG-004",
      `工具 "${name}" 声明了外部配置，但 src/server/pi/tools/ 下找不到定义它的 builder 文件。`,
    );
    continue;
  }
  for (const kind of declared) {
    const consumer = CONSUMER_BY_CONFIG[kind];
    const consumed = files.some((file) =>
      codeLines(readFileSync(file, "utf8")).some((line) => consumer.test(line)),
    );
    if (consumed) continue;
    report(
      path.relative(repositoryRoot, files[0]).split(path.sep).join("/"),
      "PITOOLCFG-004",
      `工具 "${name}" 声明了 ${kind}，但源码里没有对应的消费（${consumer.source}）——填了也不会生效。`,
    );
  }
}

// PITOOLCFG-008：22 个对话 builder 各必须有 config 声明（ADR-0105 D2，审查 H5/S-01）。
// 定位是**静态镜像**，不是第一道拦截：删掉某个 builder 的 `.config =` 时，registry.ts 的装载
// 自检 `assertEveryBuilderHasConfig()` 会先在 import 期抛错（实测：删 `timeNowTool.config = {}`
// → `工具 builder 缺少 config 声明：[timeNow]`，进程 exit 1）。本条覆盖「自检被移除或绕过」
// 的情形，判定条件收紧到「代码行、且在本文件 defineTool( 之后」——注释里写一句不算。
const BUILDER_CONFIG_MARKER = /\.config\s*=\s*\{/u;

function hasBuilderConfig(file: string): boolean {
  const lines = codeLines(readFileSync(file, "utf8"));
  const defineAt = lines.findIndex((line) => line.includes("defineTool("));
  if (defineAt < 0) return false;
  return lines.some((line, index) => index > defineAt && BUILDER_CONFIG_MARKER.test(line));
}

let buildersWithConfig = 0;
for (const name of PI_TOOL_NAMES) {
  const files = filesDefiningTool(name);
  if (files.length === 0) continue; // 003 已报 builder 缺失，这里不重复
  if (files.some(hasBuilderConfig)) {
    buildersWithConfig++;
  } else {
    report(
      path.relative(repositoryRoot, files[0]).split(path.sep).join("/"),
      "PITOOLCFG-008",
      `工具 "${name}" 的 builder 缺少 .config = 声明——漏挂会让配置需求无法派生。`,
    );
  }
}

/**
 * PITOOLCFG-009 的两条规范：三属性清单 + 每种键的合法值（ADR-0106）。
 *
 * 值在源码里是文本，故逐字符串比对而不做「truthy」判断——`key: 1` / `key: "true"` 在
 * `as any` 之下都是真值，但派生层与装配门控用的是 `=== true` / `!== false`，写错形态会
 * 两处结论不一致。
 */
const CONFIG_KEYS = ["key", "url", "headers"] as const;
const CONFIG_VALUE_SPEC: Record<string, (value: string) => boolean> = {
  key: (value) => value === "true" || value === "false",
  url: (value) => value === "true" || value === "false",
  headers: (value) =>
    value === "false" ||
    value === `"optional"` || value === `"required"` ||
    value === `'optional'` || value === `'required'`,
};

/** 相对仓库根的正斜杠路径（报告定位用，与既有 report 调用同形）。 */
function relativePath(file: string): string {
  return path.relative(repositoryRoot, file).split(path.sep).join("/");
}

/**
 * 从 registry.ts 文本解析「工具名 → builder 标识符」。
 *
 * 解析 `CONVERSATION_BUILDERS` 对象字面量的 `name: builder,` 行，不 import 该常量——门禁跑在
 * tsx 下，import 会连带执行装配层；文本解析对本检查足够，且 `assertEveryBuilderHasConfig()`
 * 已保证该表结构不被换掉。
 */
function conversationBuilderNames(): Map<string, string> {
  const map = new Map<string, string>();
  const text = readFileSync(REGISTRY_FILE, "utf8");
  const start = text.indexOf("const CONVERSATION_BUILDERS");
  const end = text.indexOf("};", start);
  if (start < 0 || end < 0) return map;
  for (const line of text.slice(start, end).split("\n")) {
    const match = /^\s*(\w+):\s*(\w+),\s*$/u.exec(line);
    if (match !== null) map.set(match[1], match[2]);
  }
  return map;
}

/**
 * 取源码里所有 `<builder>.config = { … }` 赋值，返回 builder 名与对象体文本。
 *
 * 用括号配平截对象体（不按行切）：`.config` 后续可能被格式化成多行，按行取会把值截断成
 * 半截字符串，形如 `headers: "optio` 会被误报成非法值。
 */
function configAssignments(text: string): {builder: string; body: string}[] {
  const assignments: {builder: string; body: string}[] = [];
  const pattern = /(\w+)\.config\s*=\s*\{/gu;
  let match = pattern.exec(text);
  while (match !== null) {
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let cursor = open;
    for (; cursor < text.length; cursor++) {
      if (text[cursor] === "{") depth++;
      else if (text[cursor] === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    assignments.push({builder: match[1], body: text.slice(open + 1, cursor)});
    pattern.lastIndex = cursor + 1;
    match = pattern.exec(text);
  }
  return assignments;
}

/** 对象体文本 → `[{name, value}]`。空体（`{}`）返回空数组。 */
function configEntries(body: string): {name: string; value: string}[] {
  const entries: {name: string; value: string}[] = [];
  for (const part of body.split(",")) {
    const trimmed = part.trim();
    if (trimmed === "") continue;
    const colon = trimmed.indexOf(":");
    if (colon < 0) {
      entries.push({name: trimmed, value: ""});
      continue;
    }
    entries.push({
      name: trimmed.slice(0, colon).trim(),
      value: trimmed.slice(colon + 1).trim(),
    });
  }
  return entries;
}

// PITOOLCFG-009：`.config` 的三属性齐全 + 值形状 + 挂载归属（ADR-0105 D2，ADR-0106 扩到齐全与重复）。
// 008 只验「有 `.config = {`」，四类漏网它抓不到：
// - 漏写属性（只写 `{url: true}`）：可选时代派生层读到 undefined，与 `false` 不可区分；
// - 拼错键名（`keys: true` / `header: "optional"`）：派生层只认三类键，错键静默失效；
// - 同一键写两遍：后写覆盖前写，前一份意图静默丢失；
// - 挂错 builder（写成同文件另一个 builder 的 `.config`）：TS 完全合法（两个 builder 都能是
//   BuilderWithConfig），派生表读不到声明，该工具的配置能力静默消失。
const builderByName = conversationBuilderNames();
let configSpecChecked = 0;
for (const name of PI_TOOL_NAMES) {
  const expectedBuilder = builderByName.get(name);
  const files = filesDefiningTool(name);
  if (expectedBuilder === undefined || files.length === 0) continue;
  const assignments = files.flatMap((file) =>
    configAssignments(codeLines(readFileSync(file, "utf8")).join("\n")).map(
      (assignment) => ({...assignment, file}),
    ),
  );
  const own = assignments.filter((assignment) => assignment.builder === expectedBuilder);
  if (own.length === 0) {
    // 一条都没有时归 008 报（漏挂）；这里只报「挂到别的 builder 上了」。
    if (assignments.length > 0) {
      report(
        relativePath(assignments[0].file),
        "PITOOLCFG-009",
        `工具 "${name}" 的 .config 挂在 "${assignments[0].builder}" 上，应挂在 ` +
          `"${expectedBuilder}"——挂错 builder 时派生表读不到，配置能力静默消失。`,
      );
    }
    continue;
  }
  configSpecChecked++;
  for (const assignment of own) {
    const entries = configEntries(assignment.body);
    const names = entries.map((entry) => entry.name);
    // 三属性齐全（ADR-0106）：false 也要写出来——漏写的属性与「显式关闭」在派生层
    // 不可区分，管理页也就无法说清「这个工具到底读不读这类配置」。
    for (const key of CONFIG_KEYS) {
      if (!names.includes(key)) {
        report(
          relativePath(assignment.file),
          "PITOOLCFG-009",
          `工具 "${name}" 的 .config 缺少 ${key}；三个属性都必须显式写（不需要就写 false）。`,
        );
      }
    }
    const duplicated = names.filter((entryName, index) => names.indexOf(entryName) !== index);
    for (const entryName of new Set(duplicated)) {
      report(
        relativePath(assignment.file),
        "PITOOLCFG-009",
        `工具 "${name}" 的 .config 重复声明 ${entryName}；后写的那份会静默覆盖前一份。`,
      );
    }
    for (const entry of entries) {
      const spec = CONFIG_VALUE_SPEC[entry.name];
      if (spec === undefined) {
        report(
          relativePath(assignment.file),
          "PITOOLCFG-009",
          `工具 "${name}" 的 .config 出现未定义键 "${entry.name}"；只允许 key / url / headers` +
            `（派生层不认其它键，写了不生效）。`,
        );
        continue;
      }
      if (!spec(entry.value)) {
        report(
          relativePath(assignment.file),
          "PITOOLCFG-009",
          `工具 "${name}" 的 .config 里 ${entry.name} 的值是 ${entry.value}；` +
            `${entry.name === "headers"
              ? `只能是 false / "optional" / "required"`
              : "只能是 true / false"}。`,
        );
      }
    }
  }
}

// PITOOLCFG-005：管理页必须给每个工具渲染同构的三类输入位置。
const toolsTab = readFileSync(TOOLS_TAB_FILE, "utf8");
const HIDDEN_CONTROL_PATTERNS = [
  {label: "key", pattern: /\{tool\.needsKey\s*(?:&&|\?)/u},
  {label: "url", pattern: /\{tool\.needsUrl\s*(?:&&|\?)/u},
  {label: "headers", pattern: /\{tool\.headersMode\s*!==\s*null\s*(?:&&|\?)/u},
  // 正条件整卡开关会把三类控件一起藏掉；`!tool.hasExternalConfig &&` 是显示内置数据标注，放过。
  {label: "hasExternalConfig", pattern: /\{tool\.hasExternalConfig\s*(?:&&|\?)/u},
];
for (const {label, pattern} of HIDDEN_CONTROL_PATTERNS) {
  if (pattern.test(toolsTab)) {
    report(
      "src/components/admin/pi/PiToolsTab.tsx",
      "PITOOLCFG-005",
      `${label} 输入位置被 needsX 条件隐藏；22 个工具必须都显示三类控件。`,
    );
  }
}
/**
 * 标题存在不等于控件渲染：三组各自还要有保存入口 + 未消费标注键，缺一即视为该组没做完。
 * 数字从源码里实际出现的次数算，不写死 22/22——名单变动时输出会跟着变。
 */
const CONTROL_MARKERS = [
  ["key", "pi.tools.keyLabel", "pi.tools.keySave", "pi.tools.keyInternalHint"],
  ["url", "pi.tools.urlLabel", "pi.tools.urlSave", "pi.tools.urlInternalHint"],
  ["headers", "pi.tools.headersLabel", "pi.tools.headersSave", "pi.tools.headersInternalHint"],
] as const;
for (const [label, titleKey, saveKey, internalKey] of CONTROL_MARKERS) {
  for (const key of [titleKey, saveKey, internalKey]) {
    // 内部工具 hint 走三元 `t(cond ? "…Hint" : "…InternalHint")`，故匹配键名本身而非 `t("…")`。
    if (!toolsTab.includes(`"${key}"`)) {
      report(
        "src/components/admin/pi/PiToolsTab.tsx",
        "PITOOLCFG-005",
        `${label} 输入位置缺少 i18n 键 "${key}"（标题 / 保存 / 未消费标注三处必须齐全）。`,
      );
    }
  }
}

/**
 * PITOOLCFG-006/007 共用的「带配置工具代码规范」要素清单。
 *
 * 每项是一条正则——贯彻模板骨架（docs/pi/pi-tool-template.md「带外部配置的工具骨架」）：
 * - ENDPOINT 常量：统一写 `const ENDPOINT = "https://…"`，每个工具同名、只值不同。
 * - DB 优先回落：`stored === null || stored === "" ? ENDPOINT : stored`，db 值优先、空回落默认。
 * - new URL + searchParams：拼 query 用 `new URL(endpoint)` + `.searchParams.set`，禁字符串拼 `?`。
 * 这三条对所有声明 url 的工具一致；key/headers 的消费调用由 004 覆盖，key 按需不强求。
 */
const URL_SPEC_MARKERS = [
  {label: "默认 url 常量（const ENDPOINT = \"https://…\"）",
   pattern: /const\s+ENDPOINT\s*=\s*["']https:\/\//u},
  {label: "db 空回落默认三元（stored === null || stored === \"\" ? ENDPOINT : stored）",
   pattern: /stored\s*===\s*null\s*\|\|\s*stored\s*===\s*["']{2}\s*\?\s*ENDPOINT\s*:\s*stored/u},
  {label: "new URL + searchParams.set 拼参（禁字符串拼 '?'）",
   pattern: /new\s+URL\(\s*endpoint\s*\)[\s\S]*?\.searchParams\.set\(/u},
] as const;

/** 取 start 标记之后的内容；end 传 null 表示取到文件末尾（骨架是最后一节）。 */
function sectionBetween(text: string, start: string, end: string | null): string | null {
  const from = text.indexOf(start);
  if (from < 0) return null;
  const to = end === null ? text.length : text.indexOf(end, from + start.length);
  return to < 0 ? null : text.slice(from + start.length, to);
}

// PITOOLCFG-006：模板必须给出「带外部配置的工具骨架」，且骨架里规范要素齐全。
// 用户 2026-11-27 打回：「只在模板增加说明，模板示例还是没有——定义规范必须应用到模板上」。
const template = readFileSync(TEMPLATE_FILE, "utf8");
const CONFIG_SKELETON_HEADING = "## 带外部配置的工具骨架";
const configSkeleton = sectionBetween(template, CONFIG_SKELETON_HEADING, null);
if (configSkeleton === null) {
  report("docs/pi/pi-tool-template.md", "PITOOLCFG-006",
    `模板缺少「${CONFIG_SKELETON_HEADING}」代码块；规范必须落到可复制的示例，不能只写说明。`);
} else {
  for (const {label, pattern} of URL_SPEC_MARKERS) {
    if (!pattern.test(configSkeleton)) {
      report("docs/pi/pi-tool-template.md", "PITOOLCFG-006",
        `带配置骨架缺少规范要素：${label}。`);
    }
  }
  // 骨架里的两类真实消费（url/headers）；key 是按需声明，由 004 对实际声明的工具检查。
  for (const consumer of ["readToolBaseUrl", "readToolRequestHeaders"]) {
    if (!configSkeleton.includes(consumer)) {
      report("docs/pi/pi-tool-template.md", "PITOOLCFG-006",
        `带配置骨架缺少消费调用 ${consumer}。`);
    }
  }
}

// PITOOLCFG-007：存量外部工具必须按规范实现。内部工具（{}）跳过——它们无 url 可回落。
// 「已符合」由本门禁判定并打印数字，不靠人工口头报「已改完」。
let checkedExternalTools = 0;
for (const [name, requirement] of Object.entries(PI_TOOL_CONFIG_REQUIREMENTS)) {
  if (requirement.url !== true) continue; // 当前只有声明 url 的工具要过 url 规范
  const files = filesDefiningTool(name);
  if (files.length === 0) continue; // 004 已报 builder 缺失，这里不重复
  checkedExternalTools++;
  const source = files.map((file) => readFileSync(file, "utf8")).join("\n");
  for (const {label, pattern} of URL_SPEC_MARKERS) {
    if (!pattern.test(source)) {
      report(
        path.relative(repositoryRoot, files[0]).split(path.sep).join("/"),
        "PITOOLCFG-007",
        `工具 "${name}" 声明了 url，但源码缺少规范要素：${label}。`,
      );
    }
  }
}

// PITOOLCFG-010：ENDPOINT 是工具文件的**标准端点常量**（标准名，禁个性名如 OPEN_METEO_ENDPOINT）。
// 两种形态按 url 声明区分，缺一即报：
//   - url: true  → 代码行 `const ENDPOINT = "https://…"`（真实回落值，execute 的默认端点）。
//   - url: false → 注释占位 `ENDPOINT = ""`（块注释内，显式声明「本工具不连外部端点」）。
// 为什么 url: false 不写代码态空串：`astro/tsconfigs/strictest` 开了 `noUnusedLocals`，
// 未被引用的 `const ENDPOINT = ""` 会报 TS6133；注释占位既保留标准位置，又让「不需要端点」
// 与「忘了写」可区分（与三属性必填同一哲学：ADR-0106）。
const CODE_ENDPOINT = /^const\s+ENDPOINT\s*=\s*["']https:\/\//mu;
const COMMENT_ENDPOINT = /(?:\/\*\*?|\/\/)[^\n]*\bENDPOINT\s*=\s*["']{2}/u;
// 个性端点名：大写常量且以 `_ENDPOINT` 结尾（标准 `ENDPOINT` 本身不匹配）。
const ROGUE_ENDPOINT_NAME = /\b[A-Z][A-Z0-9_]*(?<!^)_ENDPOINT\b/gu;

// 工具文件定位用「`.config` 赋值所在文件」，不用 filesDefiningTool——后者按「内容含工具名」
// 匹配，`propose-task-complete.ts` 的注释提到 `writeTaskComplete` 会被误命中。
const fileByBuilder = new Map<string, string>();
for (const file of walk(toolsRoot, (candidate) => candidate.endsWith(".ts"))) {
  if (file === REGISTRY_FILE || file.endsWith("shared.ts")) continue;
  for (const assignment of configAssignments(readFileSync(file, "utf8"))) {
    if (!fileByBuilder.has(assignment.builder)) fileByBuilder.set(assignment.builder, file);
  }
}

let endpointChecked = 0;
for (const name of PI_TOOL_NAMES) {
  const requirement = PI_TOOL_CONFIG_REQUIREMENTS[name];
  const builder = builderByName.get(name);
  const file = builder === undefined ? undefined : fileByBuilder.get(builder);
  if (file === undefined) continue; // 008 已报漏挂 .config
  endpointChecked++;
  const text = readFileSync(file, "utf8");
  const rel = path.relative(repositoryRoot, file).split(path.sep).join("/");
  const declaredInCode = CODE_ENDPOINT.test(text);
  const declaredInComment = COMMENT_ENDPOINT.test(text);
  if (requirement.url) {
    if (!declaredInCode) {
      report(
        rel,
        "PITOOLCFG-010",
        `工具 "${name}" 声明了 url: true，源码必须有代码行 const ENDPOINT = "https://…"` +
          `（execute 的默认端点）；注释占位不算。`,
      );
    }
    if (declaredInComment) {
      report(
        rel,
        "PITOOLCFG-010",
        `工具 "${name}" 声明了 url: true，却把 ENDPOINT 写成注释占位——` +
          `开了端点外置就必须给出真实默认值。`,
      );
    }
  } else {
    if (!declaredInComment) {
      report(
        rel,
        "PITOOLCFG-010",
        `工具 "${name}" 的 url 为 false，源码必须有注释占位（块注释内写 ENDPOINT = ""）` +
          ` 声明「不连外部端点」，否则与漏写不可区分。`,
      );
    }
    if (declaredInCode) {
      report(
        rel,
        "PITOOLCFG-010",
        `工具 "${name}" 的 url 为 false，却声明了代码态 const ENDPOINT——` +
          `不外置端点就不留死常量。`,
      );
    }
  }
  for (const match of text.matchAll(ROGUE_ENDPOINT_NAME)) {
    report(
      rel,
      "PITOOLCFG-010",
      `工具 "${name}" 用了个性端点常量名 "${match[0]}"；端点常量一律叫 ENDPOINT（标准名，禁个性名）。`,
    );
  }
}

finish("pi tool config");

if (violationCount() === 0) {
  const requirements = Object.values(PI_TOOL_CONFIG_REQUIREMENTS);
  const withConfig = requirements.filter(hasExternalToolConfig).length;
  const withKey = requirements.filter((requirement) => requirement.key).length;
  const withUrl = requirements.filter((requirement) => requirement.url).length;
  const withHeaders = requirements.filter((requirement) => requirement.headers !== false).length;
  const controlCount = CONTROL_MARKERS.filter(([, titleKey]) =>
    toolsTab.includes(`t("${titleKey}")`),
  ).length;
  console.log(
    `OK: ${PI_TOOL_NAMES.length} 个对话工具全部登记，其中 ${withConfig} 个开了外部配置` +
      `（key ${withKey} / url ${withUrl} / headers ${withHeaders}），声明与消费端一致；` +
      `builder config ${buildersWithConfig}/${PI_TOOL_NAMES.length} 齐全；` +
      `${configSpecChecked}/${PI_TOOL_NAMES.length} 个 .config 三属性齐全且形状、归属合规；` +
      `管理页 ${PI_TOOL_NAMES.length}/${PI_TOOL_NAMES.length} 工具` +
      `${controlCount}/3 类控件齐全（无条件渲染）；模板带配置骨架规范要素齐全，` +
      `${checkedExternalTools}/${withUrl} 个开了 url 的工具按规范实现；` +
      `${endpointChecked}/${PI_TOOL_NAMES.length} 个工具 ENDPOINT 标准声明齐全` +
      `（${withUrl} 个代码态真值 / ${PI_TOOL_NAMES.length - withUrl} 个注释占位）。`,
  );
}
