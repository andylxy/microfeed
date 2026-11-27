/**
 * 工具层装配（T05b）。
 *
 * 覆盖三件只能靠装配一次才看得见的事：
 * 1. 装进去的工具数与 `PI_TOOL_NAMES` 完全一致（少一个 = 模型少一条路，多一个 = 白名单泄漏）；
 * 2. 全部工具的**参数 schema 里没有 `ownerUserId`**——账号只能来自闭包，
 *    模型无法通过参数读写别的账号；
 * 3. 空账号直接拒，不会以空 owner 装配出一个「能跑但查不到数据」的工具集。
 *
 * 另加执行器白名单（ADR-0090 D4）的三条：名单与 `PI_EXECUTOR_TOOL_NAMES` 一致、
 * 不含标完成/提议类工具、`writeTaskUpdate` 的可写面不含 `description` / `dueAt`
 * （说明与截止时间是任务的内容字段，归人维护，执行器只推进标题/优先级/拆新任务）。
 */

import {createRegistry} from "@earendil-works/pi-durable";
import {describe, expect, it} from "vitest";

import {
  executorToolset,
  installPiTools,
  PI_EXECUTOR_TOOL_NAMES,
  PI_TOOL_EXTENSION,
  PI_TOOL_NAMES,
} from "@/server/pi/tools";
import type {PiToolContext} from "@/server/pi/tools";
import {timeNowTool} from "@/server/pi/tools/time/now";
import {catalogSearchBooksTool} from "@/server/pi/tools/catalog/search-books";
import {catalogGetBookTool} from "@/server/pi/tools/catalog/get-book";
import {catalogListChaptersTool} from "@/server/pi/tools/catalog/list-chapters";
import {catalogGetReceiptTool} from "@/server/pi/tools/catalog/get-receipt";
import {catalogGetFangTool} from "@/server/pi/tools/catalog/get-fang";
import {catalogGetFangBodyTool} from "@/server/pi/tools/catalog/get-fang-body";
import {catalogGetYaoTool} from "@/server/pi/tools/catalog/get-yao";
import {factSearchTool} from "@/server/pi/tools/memory/fact-search";
import {factGetTool} from "@/server/pi/tools/memory/fact-get";
import {noteSearchTool} from "@/server/pi/tools/memory/note-search";
import {noteGetTool} from "@/server/pi/tools/memory/note-get";
import {writeFactTool} from "@/server/pi/tools/memory/write-fact";
import {writeFactCorrectTool} from "@/server/pi/tools/memory/write-fact-correct";
import {writeNoteTool} from "@/server/pi/tools/memory/write-note";
import {taskListTool} from "@/server/pi/tools/task/task-list";
import {ruleListTool} from "@/server/pi/tools/task/rule-list";
import {writeTaskTool} from "@/server/pi/tools/task/write-task";
import {writeTaskCompleteTool} from "@/server/pi/tools/task/write-task-complete";
import {writeTaskUpdateTool} from "@/server/pi/tools/task/write-task-update";
import {proposeRuleChangeTool} from "@/server/pi/tools/proposal/propose-rule-change";
import {proposeTaskCompleteTool} from "@/server/pi/tools/proposal/propose-task-complete";
import {weatherCurrentTool} from "@/server/pi/tools/weather/current";
import {emptyPiDatabase} from "./support/pi-sqlite-db";
import {restoreToolConfigAfterEach, testProviderKeyEnv} from "./support/pi-tool-config-fixture";

// 钩子只能在测试文件顶层注册（理由见夹具注释）：每个用例结束后把配置清单还原。
restoreToolConfigAfterEach();

const OWNER = "u1";

function install() {
  const registry = createRegistry();
  // installPiTools 改 async（读库底座人设 + 全局启停禁用名单 + 配置门控），这里 await。
  return Promise.resolve(
    installPiTools(registry, emptyPiDatabase(), OWNER, testProviderKeyEnv()),
  ).then(() =>
    registry.snapshot(),
  );
}

function executorContext(): PiToolContext {
  // 执行器路径恒传空 resolvedKeys（ADR-0105 D5），与 providers.ts 一致。
  return {db: emptyPiDatabase(), ownerUserId: OWNER, env: testProviderKeyEnv(), resolvedKeys: {}};
}

/** `obj()` 产出的 JSON Schema；取 `properties` 的键名集合即工具的可写面。 */
function writableKeys(parameters: unknown): string[] {
  const properties = (parameters as {properties?: Record<string, unknown>}).properties ?? {};
  return Object.keys(properties).sort();
}

describe("installPiTools", () => {
  it("装齐 PI_TOOL_NAMES 全部工具，名字集合一致", async () => {
    const snapshot = await install();
    const names = snapshot.tools().map(({tool}) => tool.name);

    expect(names).toHaveLength(PI_TOOL_NAMES.length);
    expect([...names].sort()).toEqual([...PI_TOOL_NAMES].sort());
    expect(snapshot.installed().map((extension) => extension.name)).toEqual([PI_TOOL_EXTENSION]);
    expect(snapshot.sections()).toHaveLength(1);
  });

  it("参数 schema 里没有 ownerUserId（账号不可由模型指定）", async () => {
    const snapshot = await install();

    for (const {tool} of snapshot.tools()) {
      expect(
        JSON.stringify(tool.parameters ?? {}),
        `${tool.name} 的参数 schema 暴露了 ownerUserId`,
      ).not.toContain("ownerUserId");
    }
  });

  it("每个工具都有非空 description（模型靠它选工具）", async () => {
    for (const {tool} of (await install()).tools()) {
      expect(tool.description?.length ?? 0).toBeGreaterThan(8);
    }
  });

  it("空账号直接拒", async () => {
    await expect(
      installPiTools(createRegistry(), emptyPiDatabase(), "   ", testProviderKeyEnv()),
    ).rejects.toMatchObject({i18nKey: "errors.pi.invalidInput"});
  });

  it("每工具一文件：23 个 builder 产出的 name 集合 = 两份名单并集去重（23 个）", () => {
    // 22 个接 context 的工具 builder 各调一次，取 name。
    const context: PiToolContext = {
      db: emptyPiDatabase(), ownerUserId: OWNER, env: testProviderKeyEnv(), resolvedKeys: {},
    };
    const builtNames = [
      catalogSearchBooksTool(context),
      catalogGetBookTool(context),
      catalogListChaptersTool(context),
      catalogGetReceiptTool(context),
      catalogGetFangTool(context),
      catalogGetFangBodyTool(context),
      catalogGetYaoTool(context),
      factSearchTool(context),
      factGetTool(context),
      noteSearchTool(context),
      noteGetTool(context),
      writeFactTool(context),
      writeFactCorrectTool(context),
      writeNoteTool(context),
      taskListTool(context),
      ruleListTool(context),
      writeTaskTool(context),
      writeTaskCompleteTool(context),
      writeTaskUpdateTool(context),
      proposeRuleChangeTool(context),
      proposeTaskCompleteTool(context),
      weatherCurrentTool(context),
    ].map(({name}) => name);
    // timeNowTool 是唯一不接 context 的工具，单独调用。
    const timeNowName = timeNowTool().name;

    const expected = new Set<string>([...PI_TOOL_NAMES, ...PI_EXECUTOR_TOOL_NAMES]);
    expect(expected.size).toBe(23);
    expect([...builtNames, timeNowName].sort()).toEqual([...expected].sort());
  });
});

describe("executorToolset（执行器白名单，ADR-0090 D4）", () => {
  it("装齐 PI_EXECUTOR_TOOL_NAMES，名字集合一致", () => {
    const names = executorToolset(executorContext()).map(({name}) => name);

    expect([...names].sort()).toEqual([...PI_EXECUTOR_TOOL_NAMES].sort());
  });

  it("writeTaskUpdate 的可写面只有 id/title/priority（说明/截止时间归人维护）", () => {
    const tool = executorToolset(executorContext()).find(({name}) => name === "writeTaskUpdate");

    expect(tool).toBeDefined();
    // description（说明）与 dueAt 是任务的内容字段，归人维护；执行器只推进标题/优先级。
    expect(writableKeys(tool?.parameters)).toEqual(["id", "priority", "title"]);
  });

  it("持有 writeTaskComplete，AI 可主动把目标任务标完成", () => {
    const names = executorToolset(executorContext()).map(({name}) => name);

    expect(names).toContain("writeTaskComplete");
  });

  it("没有产生提议 / 越界写的工具", () => {
    const names = executorToolset(executorContext()).map(({name}) => name);

    for (const banned of [
      "proposeTaskComplete",
      "proposeRuleChange",
      "writeFact",
      "writeFactCorrect",
      "writeNote",
    ]) {
      expect(names).not.toContain(banned);
    }
  });
});

describe("共享底座 prompt（ADR-0096 D3）", () => {
  it("不再写死任何工具名清单，切 agent 后不会与工具子集矛盾", async () => {
    const {SYSTEM_PROMPT} = await import("@/server/pi/tools/registry");
    for (const name of PI_TOOL_NAMES) {
      expect(SYSTEM_PROMPT).not.toContain(name);
    }
  });

  it("保留写库审计、时间口径与中文短关键词的通用说明", async () => {
    const {SYSTEM_PROMPT} = await import("@/server/pi/tools/registry");
    expect(SYSTEM_PROMPT).toContain("审计日志");
    expect(SYSTEM_PROMPT).toContain("UTC");
    expect(SYSTEM_PROMPT).toContain("短关键词");
  });
});
