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
 *   - PITOOLCFG-004  声明了某类配置，但该工具源码里没有对应的读取调用
 *                    （`readToolBaseUrl` / `readToolKeyCipher` / `readToolRequestHeaders`）。
 *                    「声明了」不等于「有消费端」，缺消费端的声明会让管理页出现一个填了
 *                    也不生效的输入框。
 *   - PITOOLCFG-005  管理页按 `needsX` 条件隐藏 key / url / headers 输入位置（用户
 *                    2026-11-27「结构统一」明令：22 个工具都要有同构的三类控件）。
 *
 * 规则 001/002 类型系统（`Record<PiToolName, …>`）已能拦住，本门禁兜运行时与 `as any`
 * 绕过；003/004/005 类型系统管不到，是本门禁的主要价值。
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

/** 配置类型 → 工具源码里必须出现的读取函数名。 */
const CONSUMER_BY_CONFIG = {
  key: "readToolKeyCipher",
  url: "readToolBaseUrl",
  headers: "readToolRequestHeaders",
} as const;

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
for (const [name, requirement] of Object.entries(PI_TOOL_CONFIG_REQUIREMENTS)) {
  const declared = (["key", "url", "headers"] as const).filter(
    (kind) => requirement[kind] !== undefined,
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
    if (files.some((file) => readFileSync(file, "utf8").includes(consumer))) continue;
    report(
      path.relative(repositoryRoot, files[0]).split(path.sep).join("/"),
      "PITOOLCFG-004",
      `工具 "${name}" 声明了 ${kind}，但它的源码里没有调用 ${consumer}——填了也不会生效。`,
    );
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

finish("pi tool config");

if (violationCount() === 0) {
  const withConfig = Object.values(PI_TOOL_CONFIG_REQUIREMENTS)
    .filter(hasExternalToolConfig).length;
  const controlCount = CONTROL_MARKERS.filter(([, titleKey]) =>
    toolsTab.includes(`t("${titleKey}")`),
  ).length;
  console.log(
    `OK: ${PI_TOOL_NAMES.length} 个对话工具全部登记，其中 ${withConfig} 个声明外部配置，` +
      `声明与消费端一致；管理页 ${PI_TOOL_NAMES.length}/${PI_TOOL_NAMES.length} 工具` +
      `${controlCount}/3 类控件齐全（无条件渲染）。`,
  );
}
