import {readFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {describe, expect, it} from "vitest";

const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));

async function read(relative: string): Promise<string> {
  return readFile(path.join(repositoryRoot, relative), "utf8");
}

/**
 * 审计日志要给人看，不是给开发者看的：工具名 / 表名 / 列名都得翻译成动作短语与对象名，
 * 原始 JSON 只能收进折叠层，默认不铺在页面上。
 */
describe("admin pi audit log", () => {
  it("renders each record as a human-readable log line instead of a JSON dump", async () => {
    const tab = await read("src/components/admin/pi/PiAuditTab.tsx");

    // 动作短语与对象名走翻译层
    expect(tab).toContain("TOOL_ACTION_KEYS");
    expect(tab).toContain("actionLabel(entry.tool)");
    expect(tab).toContain("targetLabel(entry.targetTable)");
    // 下拉选项同样翻译，不能把 writeFact / pi_rule 原样铺给用户
    expect(tab).toContain("actionLabel(value)");
    expect(tab).toContain("targetLabel(value)");

    // 字段差异逐行：字段名 + 旧值删除线 + 箭头 + 新值
    expect(tab).toContain("fieldLabel(change.field)");
    expect(tab).toContain("line-through");
    expect(tab).toContain('<span aria-hidden>→</span>');
    expect(tab).toContain("valueText(change.from)");
    expect(tab).toContain("valueText(change.to)");

    // 原始 JSON 收进折叠层：未展开时不渲染 <pre>
    expect(tab).toContain("logShowRaw");
    expect(tab).toContain("logHideRaw");
    expect(tab).toContain("expanded ?");
    expect(tab).toContain("prettyJson(entry.beforeJson)");

    // 新增 / 删除 / 无字段差异三种没有成对快照或没有差异的情况各有说法
    expect(tab).toContain('t("pi.audit.logAdded")');
    expect(tab).toContain('t("pi.audit.logDeleted")');
    expect(tab).toContain('t("pi.audit.logNoChange")');

    // 读工具按动词尾巴识别，不按前缀：`ruleAutoComplete` 是写操作，不能显示成「查询」
    expect(tab).toContain("toolRuleAutoComplete");
    expect(tab).toContain("[Ss]earch$");
    // 没登记短语的写工具要把原名一起显示，否则用户只看到「其他操作」
    expect(tab).toContain("hasActionWord(entry.tool)");
  });

  it("keeps both languages in mirror for the new log copy", async () => {
    const [zh, en] = await Promise.all([
      read("src/shared/i18n/zh-CN.ts"),
      read("src/shared/i18n/en.ts"),
    ]);
    const keys = [
      "logOperator",
      "logChanged",
      "logAdded",
      "logDeleted",
      "logNoChange",
      "logShowRaw",
      "logHideRaw",
      "logEmpty",
      "toolWriteFact",
      "toolWriteNote",
      "toolWriteTask",
      "toolWriteTaskUpdate",
      "toolWriteTaskComplete",
      "toolProposeRuleChange",
      "toolProposeTaskComplete",
      "toolRead",
      "toolUnknown",
      "targetFact",
      "targetNote",
      "targetTask",
      "targetRule",
      "fieldContent",
      "fieldTitle",
      "fieldDueAt",
      "fieldPriority",
      "fieldStatus",
    ];
    for (const key of keys) {
      expect(zh, `zh-CN 缺少 ${key}`).toContain(`${key}:`);
      expect(en, `en 缺少 ${key}`).toContain(`${key}:`);
    }
  });
});