/**
 * Pi 工具全局启停（用户 2026-11-26 拍板「先做工具」）。
 *
 * 覆盖四件只能靠实跑才看得见的事：
 * 1. **store 读写**：`pi_tool_registry` 库无行 = 全部启用（getDisabledToolNames 空集），
 *    切换后 enabled 位正确落库、可重复 UPSERT 覆盖；
 * 2. **装配过滤**：`installPiTools` 装配前按禁用名单过滤，禁用的工具不进 registry
 *    （全站所有 agent 见不到），`timeNow` 强制保留（底座时间口径根基，分叉③）；
 * 3. **timeNow 拒禁**：`togglePiToolHandler` 对 timeNow 请求禁用直接 400（与 UI 置灰双保险）；
 * 4. **resolve 区分禁用 vs 未知**（分叉①）：`resolveToolRegistrations` 对「在禁用名单里」
 *    的名字静默跳过，对「既不在 registry 也不在禁用名单」的未知/退役名仍 fast-fail 400
 *    ——保留 ADR-0096 立此规的初衷（防坏数据静默变「工具全失」）。
 *
 * 执行器 5 工具不纳入启停（分叉②拍板）：`executorToolset` 不读 `pi_tool_registry`，
 * 禁用对话工具不影响执行器白名单装配。
 */

import {createRegistry} from "@earendil-works/pi-durable";
import {describe, expect, it} from "vitest";

import {AppError} from "@/shared/errors";
import {
  getDisabledToolNames,
  listToolRegistry,
  setToolEnabled,
} from "@/server/pi/tool-registry-store";
import {installPiTools, PI_TOOL_CATEGORIES, PI_TOOL_NAMES} from "@/server/pi/tools/registry";
import {
  listPiToolsHandler,
  togglePiToolHandler,
} from "@/server/pi/agent-preset-handlers";
import {resolveToolRegistrations} from "@/server/pi/agent-switch";
import type {ToolRegistration} from "@earendil-works/pi-durable";
import {emptyPiDatabase} from "./support/pi-sqlite-db";
import {restoreToolConfigAfterEach, testProviderKeyEnv} from "./support/pi-tool-config-fixture";

// 钩子只能在测试文件顶层注册（理由见夹具注释）：每个用例结束后把配置清单还原。
restoreToolConfigAfterEach();

describe("tool-registry-store", () => {
  it("库无行 = 全部启用：getDisabledToolNames 返回空集、listToolRegistry 空数组", async () => {
    const db = emptyPiDatabase();

    expect((await getDisabledToolNames(db)).size).toBe(0);
    expect(await listToolRegistry(db)).toEqual([]);
  });

  it("禁用后 getDisabledToolNames 收进该名字、listToolRegistry 反映 enabled=false", async () => {
    const db = emptyPiDatabase();
    await setToolEnabled(db, "catalogGetBook", false);

    const disabled = await getDisabledToolNames(db);
    expect(disabled.has("catalogGetBook")).toBe(true);

    const rows = await listToolRegistry(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe("catalogGetBook");
    expect(rows[0]?.enabled).toBe(false);
  });

  it("重复切换幂等：同值覆盖无害，可从禁用改回启用", async () => {
    const db = emptyPiDatabase();
    await setToolEnabled(db, "noteSearch", false);
    await setToolEnabled(db, "noteSearch", false);
    expect((await getDisabledToolNames(db)).has("noteSearch")).toBe(true);

    await setToolEnabled(db, "noteSearch", true);
    expect((await getDisabledToolNames(db)).has("noteSearch")).toBe(false);
    // 启用行仍在表里（enabled=1），不是删行——listToolRegistry 仍能看到。
    const rows = await listToolRegistry(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.enabled).toBe(true);
  });
});

describe("installPiTools 全局启停过滤", () => {
  it("无禁用行时装配全量 22 个工具", async () => {
    const registry = createRegistry();
    await installPiTools(registry, emptyPiDatabase(), "u1", testProviderKeyEnv());
    const names = registry.snapshot().tools().map(({tool}) => tool.name);

    expect(names).toHaveLength(PI_TOOL_NAMES.length);
    expect([...names].sort()).toEqual([...PI_TOOL_NAMES].sort());
  });

  it("禁用某工具后装配缺该工具，其余照常", async () => {
    const db = emptyPiDatabase();
    await setToolEnabled(db, "catalogGetBook", false);

    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = registry.snapshot().tools().map(({tool}) => tool.name);

    expect(names).not.toContain("catalogGetBook");
    expect(names).toHaveLength(PI_TOOL_NAMES.length - 1);
  });

  it("timeNow 强制保留：即使有人误写禁用行也照常装配（分叉③）", async () => {
    const db = emptyPiDatabase();
    // 直接写库绕过 handler（handler 已拒禁 timeNow），验证装配层这第二道保险。
    await setToolEnabled(db, "timeNow", false);

    const registry = createRegistry();
    await installPiTools(registry, db, "u1", testProviderKeyEnv());
    const names = registry.snapshot().tools().map(({tool}) => tool.name);

    expect(names).toContain("timeNow");
  });
});

describe("togglePiToolHandler", () => {
  it("timeNow 请求禁用直接 400（分叉③，与 UI 置灰双保险）", async () => {
    const db = emptyPiDatabase();
    try {
      await togglePiToolHandler(db, "timeNow", {enabled: false});
    } catch (error) {
      expect((error as AppError).i18nKey).toBe("errors.pi.invalidInput");
      return;
    }
    throw new Error("timeNow 禁用没有被拒");
  });

  it("timeNow 允许显式启用（幂等，不报错）", async () => {
    const db = emptyPiDatabase();
    await expect(togglePiToolHandler(db, "timeNow", {enabled: true})).resolves.toBeUndefined();
  });

  it("未知名 / 执行器专用名一律 400（只认对话 21 个）", async () => {
    const db = emptyPiDatabase();
    for (const name of ["noSuchTool", "writeTaskUpdate"]) {
      try {
        await togglePiToolHandler(db, name, {enabled: false});
      } catch (error) {
        expect((error as AppError).i18nKey).toBe("errors.pi.invalidInput");
        continue;
      }
      throw new Error(`${name} 没有被拒`);
    }
  });

  it("正常工具切换落库，listPiToolsHandler 返回 name+description+category+启停位+sharedWithExecutor", async () => {
    const db = emptyPiDatabase();
    await togglePiToolHandler(db, "factSearch", {enabled: false});

    const {entries, categoryOrder} = await listPiToolsHandler(db);
    expect(entries).toHaveLength(PI_TOOL_NAMES.length);
    const factSearch = entries.find((entry) => entry.name === "factSearch");
    expect(factSearch?.enabled).toBe(false);
    // description 从 builder 现算，非空（模型靠它选工具）。
    expect(factSearch?.description.length ?? 0).toBeGreaterThan(8);
    // category 由 PI_TOOL_CATEGORIES 派生，随每条工具下发（分组树靠它分组）。
    expect(factSearch?.category).toBe("memory");
    // factSearch 不在执行器白名单，非共享。
    expect(factSearch?.sharedWithExecutor).toBe(false);
    // 库无行的工具默认启用。
    const timeNow = entries.find((entry) => entry.name === "timeNow");
    expect(timeNow?.enabled).toBe(true);
    expect(timeNow?.category).toBe("time");
    // timeNow 在执行器白名单里，标共享。
    expect(timeNow?.sharedWithExecutor).toBe(true);
    // categoryOrder 下发 PI_TOOL_CATEGORIES 的规范 key 序，供前端树排序。
    expect(categoryOrder).toEqual(PI_TOOL_CATEGORIES.map((category) => category.key));
  });

  it("执行器共享的对话工具恰好 4 个：timeNow/taskList/writeTask/writeTaskComplete", async () => {
    const db = emptyPiDatabase();
    const {entries} = await listPiToolsHandler(db);
    const shared = entries.filter((entry) => entry.sharedWithExecutor).map((entry) => entry.name);
    expect([...shared].sort()).toEqual(["taskList", "timeNow", "writeTask", "writeTaskComplete"]);
  });
});

describe("PI_TOOL_CATEGORIES 分组（用户 2026-11-26 分组树）", () => {
  it("分类并集恰好覆盖对话 21 工具：不重、不漏、不串执行器专用名", () => {
    const categorized = PI_TOOL_CATEGORIES.flatMap((category) => category.names);
    // 不重不漏：并集排序后与 PI_TOOL_NAMES 排序完全一致。
    expect([...categorized].sort()).toEqual([...PI_TOOL_NAMES].sort());
    // 无重复归类。
    expect(new Set(categorized).size).toBe(PI_TOOL_NAMES.length);
  });

  it("每个分类键唯一（树节点的 key 必须全局唯一）", () => {
    const keys = PI_TOOL_CATEGORIES.map((category) => category.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("resolveToolRegistrations 区分禁用 vs 未知（分叉①）", () => {
  // 极简替身：只带 name，resolve 只按 name 映射、不触 execute。
  const registration = (name: string): ToolRegistration =>
    ({name, description: name, parameters: {}, execute: async () => ({output: []})}) as unknown as ToolRegistration;

  const registered = [registration("a"), registration("b")];

  it("禁用名单里的名字静默跳过，不进结果也不抛", () => {
    const resolved = resolveToolRegistrations(registered, ["a", "b"], new Set(["b"]));
    expect(resolved.map((tool) => tool.name)).toEqual(["a"]);
  });

  it("既不在 registry 也不在禁用名单的未知名仍 fast-fail 400", () => {
    expect(() => resolveToolRegistrations(registered, ["a", "ghost"], new Set(["b"])))
      .toThrow(AppError);
  });

  it("禁用名单为空时退化为原 fast-fail 行为（缺工具抛 400）", () => {
    expect(() => resolveToolRegistrations(registered, ["a", "ghost"]))
      .toThrow(AppError);
  });
});
