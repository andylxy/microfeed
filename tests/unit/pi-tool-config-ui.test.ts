/**
 * 工具页「结构统一」的静态断言（用户 2026-11-27 明令）。
 *
 * 门禁脚本本身在违规时 `process.exit(1)`，不能在单元测试里直接 import 执行；
 * 这里断言它的规则源码与管理页源码，确保 PITOOLCFG-005 真的在拦、页面真的没被条件隐藏。
 */

import {readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {describe, expect, it} from "vitest";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const toolsTab = readFileSync(
  path.join(repositoryRoot, "src", "components", "admin", "pi", "PiToolsTab.tsx"),
  "utf8",
);
const gateScript = readFileSync(
  path.join(repositoryRoot, "scripts", "check-pi-tool-config.ts"),
  "utf8",
);

describe("PITOOLCFG-005 管理页三类控件不得条件隐藏", () => {
  it("管理页源码没有 needsKey / needsUrl / headersMode 的条件渲染", () => {
    expect(toolsTab).not.toMatch(/\{tool\.needsKey\s*&&/u);
    expect(toolsTab).not.toMatch(/\{tool\.needsUrl\s*&&/u);
    expect(toolsTab).not.toMatch(/\{tool\.headersMode\s*!==\s*null\s*&&/u);
  });

  it("门禁脚本声明 005 且检查三类控件标题", () => {
    expect(gateScript).toContain("PITOOLCFG-005");
    for (const key of [
      "pi.tools.keyLabel", "pi.tools.keySave", "pi.tools.keyInternalHint",
      "pi.tools.urlLabel", "pi.tools.urlSave", "pi.tools.urlInternalHint",
      "pi.tools.headersLabel", "pi.tools.headersSave", "pi.tools.headersInternalHint",
    ]) {
      expect(gateScript).toContain(`"${key}"`);
    }
  });
});
