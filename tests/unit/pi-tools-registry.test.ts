/**
 * 工具层装配（T05b）。
 *
 * 钉住三件只能靠装配一次才看得见的事：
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

import {AppError} from "@/shared/errors";
import {
  executorToolset,
  installPiTools,
  PI_EXECUTOR_TOOL_NAMES,
  PI_TOOL_EXTENSION,
  PI_TOOL_NAMES,
} from "@/server/pi/tools";
import type {PiToolContext} from "@/server/pi/tools";
import {emptyPiDatabase} from "./support/pi-sqlite-db";

const OWNER = "u1";

function install() {
  const registry = createRegistry();
  installPiTools(registry, emptyPiDatabase(), OWNER);
  return registry.snapshot();
}

function executorContext(): PiToolContext {
  return {db: emptyPiDatabase(), ownerUserId: OWNER};
}

/** `obj()` 产出的 JSON Schema；取 `properties` 的键名集合即工具的可写面。 */
function writableKeys(parameters: unknown): string[] {
  const properties = (parameters as {properties?: Record<string, unknown>}).properties ?? {};
  return Object.keys(properties).sort();
}

describe("installPiTools", () => {
  it("装齐 PI_TOOL_NAMES 全部工具，名字集合一致", () => {
    const snapshot = install();
    const names = snapshot.tools().map(({tool}) => tool.name);

    expect(names).toHaveLength(PI_TOOL_NAMES.length);
    expect([...names].sort()).toEqual([...PI_TOOL_NAMES].sort());
    expect(snapshot.installed().map((extension) => extension.name)).toEqual([PI_TOOL_EXTENSION]);
    expect(snapshot.sections()).toHaveLength(1);
  });

  it("参数 schema 里没有 ownerUserId（账号不可由模型指定）", () => {
    const snapshot = install();

    for (const {tool} of snapshot.tools()) {
      expect(
        JSON.stringify(tool.parameters ?? {}),
        `${tool.name} 的参数 schema 暴露了 ownerUserId`,
      ).not.toContain("ownerUserId");
    }
  });

  it("每个工具都有非空 description（模型靠它选工具）", () => {
    for (const {tool} of install().tools()) {
      expect(tool.description?.length ?? 0).toBeGreaterThan(8);
    }
  });

  it("空账号直接拒", () => {
    try {
      installPiTools(createRegistry(), emptyPiDatabase(), "   ");
    } catch (error) {
      expect((error as AppError).i18nKey).toBe("errors.pi.invalidInput");
      return;
    }
    throw new Error("空账号没有被拒");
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
