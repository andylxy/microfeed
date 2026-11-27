/**
 * 工具配置规范的静态断言（2026-11-27「规范必须落到模板示例 + 已存在工具按规范改完」）。
 *
 * 门禁脚本在违规时 `process.exit(1)`，不能在单测里直接 import 执行；这里断言门禁源码、
 * 模板骨架与存量工具源码，确保 PITOOLCFG-006/007 真在拦、模板示例真把规范写成代码、
 * weatherCurrent 真按规范实现。真正的红→绿由 yarn pi:config-check 手动跑验证。
 */

import {readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {describe, expect, it} from "vitest";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const gateScript = readFileSync(
  path.join(repositoryRoot, "scripts", "check-pi-tool-config.ts"),
  "utf8",
);
const template = readFileSync(
  path.join(repositoryRoot, "docs", "pi", "pi-tool-template.md"),
  "utf8",
);
const weatherSource = readFileSync(
  path.join(repositoryRoot, "src", "server", "pi", "tools", "weather", "current.ts"),
  "utf8",
);

/** url 类工具的规范要素（与门禁 URL_SPEC_MARKERS 对齐）。 */
const URL_SPEC_PATTERNS = [
  /const\s+ENDPOINT\s*=\s*["']https:\/\//u,
  /stored\s*===\s*null\s*\|\|\s*stored\s*===\s*["']{2}\s*\?\s*ENDPOINT\s*:\s*stored/u,
  /new\s+URL\(\s*endpoint\s*\)[\s\S]*?\.searchParams\.set\(/u,
];

describe("PITOOLCFG-006 模板带配置骨架必须落到代码", () => {
  it("门禁脚本声明 006 且检查骨架规范要素", () => {
    expect(gateScript).toContain("PITOOLCFG-006");
    expect(gateScript).toContain("CONFIG_SKELETON_HEADING");
    expect(gateScript).toContain("URL_SPEC_MARKERS");
  });

  it("模板有「带外部配置的工具骨架」章节，且骨架里 url 规范要素齐全", () => {
    expect(template).toContain("## 带外部配置的工具骨架");
    const from = template.indexOf("## 带外部配置的工具骨架");
    expect(from).toBeGreaterThanOrEqual(0);
    const skeleton = template.slice(from);
    for (const pattern of URL_SPEC_PATTERNS) {
      expect(skeleton).toMatch(pattern);
    }
  });

  it("骨架演示 url/headers 两类消费（key 按需，不强制演示）", () => {
    const from = template.indexOf("## 带外部配置的工具骨架");
    const skeleton = template.slice(from);
    for (const consumer of ["readToolBaseUrl", "readToolRequestHeaders"]) {
      expect(skeleton).toContain(consumer);
    }
  });
});

describe("PITOOLCFG-007 已存在的外部工具按规范实现", () => {
  it("门禁脚本声明 007 且遍历声明 url 的工具", () => {
    expect(gateScript).toContain("PITOOLCFG-007");
    expect(gateScript).toContain("checkedExternalTools");
  });

  it("weatherCurrent 源码含三项 url 规范要素", () => {
    for (const pattern of URL_SPEC_PATTERNS) {
      expect(weatherSource).toMatch(pattern);
    }
  });

  it("weatherCurrent 的声明挂在 builder 上（ADR-0105 D2 派生源，三属性见 ADR-0106）", () => {
    expect(weatherSource).toContain(
      'weatherCurrentTool.config = {key: false, url: true, headers: "optional"}',
    );
    const registry = readFileSync(
      path.join(repositoryRoot, "src", "server", "pi", "tools", "registry.ts"),
      "utf8",
    );
    // 派生表从 builder 读，registry 里不再保留配置字面量（保留说明派生没生效）。
    expect(registry).not.toContain("weatherCurrent: {");
    expect(registry).toContain("CONVERSATION_BUILDERS");
  });
});

describe("PITOOLCFG-009 .config 值形状与挂载归属", () => {
  const onboarding = readFileSync(
    path.join(repositoryRoot, "docs", "pi", "add-tool-onboarding.md"),
    "utf8",
  );

  it("门禁脚本声明 009 且校验键名白名单、值形状与 builder 归属", () => {
    expect(gateScript).toContain("PITOOLCFG-009");
    expect(gateScript).toContain("CONFIG_VALUE_SPEC");
    expect(gateScript).toContain("conversationBuilderNames");
  });

  it("值形状规范：key / url 接受 true 与 false，headers 接受 false / optional / required", () => {
    expect(gateScript).toMatch(/key:\s*\(value\)\s*=>\s*value === "true" \|\| value === "false"/u);
    expect(gateScript).toMatch(/headers:\s*\(value\)[\s\S]{0,160}"required"/u);
    expect(gateScript).toMatch(/headers:\s*\(value\)[\s\S]{0,80}value === "false"/u);
  });

  it("门禁 009 还校验三属性齐全与重复声明（ADR-0106）", () => {
    expect(gateScript).toContain("CONFIG_KEYS");
    expect(gateScript).toContain("缺少 ${key}");
    expect(gateScript).toContain("重复声明");
  });

  it("模板与接入规范写明三属性必填、false 是显式关闭", () => {
    expect(template).toContain("三个属性都要写");
    expect(template).toContain("{key: false, url: false, headers: false}");
    expect(onboarding).toContain("三个键**一个都不能省**");
    expect(onboarding).toContain("三属性齐全");
  });
});
