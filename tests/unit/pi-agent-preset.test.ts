/**
 * agent 预设的 CRUD 与工具名白名单（ADR-0096）。
 *
 * 覆盖四件容易退化的行为：
 * 1. 22 个唯一工具名之外的名字（含 ADR-0091 退役的判据工具名）直接 400，
 *    不让坏数据进库——否则到 configure() 阶段映射成空数组，工具全失；
 * 2. 重复工具名拒收；空人设 / 空名拒收（fast-fail）；
 * 3. 软删后列表与读取都不返回该行，但库里行仍在（不物理删）；
 * 4. 停用不校验其它字段，坏配置也能停掉。
 */

import {describe, expect, it} from "vitest";

import {
  createAgentPresetHandler,
  deleteAgentPresetHandler,
  listAgentOptionsHandler,
  listAgentPresetsHandler,
  requireAgentPreset,
  toggleAgentPresetHandler,
  updateAgentPresetHandler,
} from "@/server/pi/agent-preset-handlers";
import {
  getAgentPreset,
  listAgentPresets,
} from "@/server/pi/agent-preset-store";
import {PI_EXECUTOR_TOOL_NAMES, PI_TOOL_NAMES} from "@/server/pi/tools/registry";
import {emptyPiDatabase} from "./support/pi-sqlite-db";

const VALID_BODY = {
  name: "中医助手",
  description: "中医典籍检索",
  instructions: "你是中医典籍助手，回答先查方剂再下结论。",
  toolNames: ["timeNow", "catalogGetFang", "catalogGetYao"],
};

describe("agent 预设 CRUD", () => {
  it("新建后能列出并读回，工具名原样保存", async () => {
    const db = emptyPiDatabase();
    const created = await createAgentPresetHandler(db, VALID_BODY);
    expect(created.name).toBe("中医助手");
    expect(created.toolNames).toEqual(["timeNow", "catalogGetFang", "catalogGetYao"]);
    expect(created.enabled).toBe(true);
    expect((await listAgentPresetsHandler(db)).entries).toHaveLength(1);
    expect((await getAgentPreset(db, created.id))?.instructions).toBe(VALID_BODY.instructions);
  });

  it("22 个唯一工具名全部可勾选", async () => {
    const db = emptyPiDatabase();
    const all = [...new Set([...PI_TOOL_NAMES, ...PI_EXECUTOR_TOOL_NAMES])];
    expect(all).toHaveLength(22);
    const created = await createAgentPresetHandler(db, {
      ...VALID_BODY,
      toolNames: all,
    });
    expect(created.toolNames).toHaveLength(22);
  });

  it("软删后列表与读取都不返回，行仍在库里", async () => {
    const db = emptyPiDatabase();
    const created = await createAgentPresetHandler(db, VALID_BODY);
    await deleteAgentPresetHandler(db, created.id);
    expect(await listAgentPresets(db)).toHaveLength(0);
    expect(await getAgentPreset(db, created.id)).toBeNull();
    const raw = await db.prepare("SELECT deleted_at FROM pi_agent_preset WHERE id = ?")
      .bind(created.id).first();
    expect(raw?.deleted_at).toBeTypeOf("string");
  });

  it("停用后 requireAgentPreset 拒绝选用", async () => {
    const db = emptyPiDatabase();
    const created = await createAgentPresetHandler(db, VALID_BODY);
    await toggleAgentPresetHandler(db, created.id, {enabled: false});
    expect((await getAgentPreset(db, created.id))?.enabled).toBe(false);
    await expect(requireAgentPreset(db, created.id)).rejects.toThrow();
  });

  it("编辑只改传入字段，未传的保留", async () => {
    const db = emptyPiDatabase();
    const created = await createAgentPresetHandler(db, VALID_BODY);
    const updated = await updateAgentPresetHandler(db, created.id, {description: "改后说明"});
    expect(updated.description).toBe("改后说明");
    expect(updated.instructions).toBe(VALID_BODY.instructions);
    expect(updated.toolNames).toEqual(VALID_BODY.toolNames);
  });
});

describe("对话页下拉窄端点（ADR-0097）", () => {
  it("只返 id / name / description，人设与工具清单不出网", async () => {
    const db = emptyPiDatabase();
    const created = await createAgentPresetHandler(db, VALID_BODY);
    const {entries} = await listAgentOptionsHandler(db);
    expect(entries).toHaveLength(1);
    const first = entries[0];
    if (!first) throw new Error("下拉应有一条预设");
    // 严格键集合：多出任何配置字段（instructions / toolNames / enabled / 时间戳）
    // 都说明有字段从全量列表漏进了窄端点。
    expect(Object.keys(first).sort()).toEqual(["description", "id", "name"]);
    expect(first).toEqual({
      id: created.id,
      name: VALID_BODY.name,
      description: VALID_BODY.description,
    });
  });

  it("停用与软删的预设不进下拉", async () => {
    const db = emptyPiDatabase();
    const off = await createAgentPresetHandler(db, {...VALID_BODY, name: "停用助手"});
    const gone = await createAgentPresetHandler(db, {...VALID_BODY, name: "已删助手"});
    await createAgentPresetHandler(db, {...VALID_BODY, name: "可用助手"});
    await toggleAgentPresetHandler(db, off.id, {enabled: false});
    await deleteAgentPresetHandler(db, gone.id);

    const {entries} = await listAgentOptionsHandler(db);
    expect(entries.map((entry) => entry.name)).toEqual(["可用助手"]);
    // 全量列表仍能看到停用的那条（管理页要能重新启用），软删两条都看不到。
    expect((await listAgentPresetsHandler(db)).entries).toHaveLength(2);
  });
});

describe("agent 预设白名单与 fast-fail", () => {
  it("退役工具名被拒，不入库", async () => {
    const db = emptyPiDatabase();
    await expect(createAgentPresetHandler(db, {
      ...VALID_BODY,
      toolNames: ["evaluateCompletionCriteria"],
    })).rejects.toThrow();
    expect(await listAgentPresets(db)).toHaveLength(0);
  });

  it("未登记的工具名被拒", async () => {
    const db = emptyPiDatabase();
    await expect(createAgentPresetHandler(db, {
      ...VALID_BODY,
      toolNames: ["notARealTool"],
    })).rejects.toThrow();
  });

  it("重复工具名被拒", async () => {
    const db = emptyPiDatabase();
    await expect(createAgentPresetHandler(db, {
      ...VALID_BODY,
      toolNames: ["timeNow", "timeNow"],
    })).rejects.toThrow();
  });

  it("空人设 / 空名 / 空载荷都拒", async () => {
    const db = emptyPiDatabase();
    await expect(createAgentPresetHandler(db, {...VALID_BODY, instructions: "   "})).rejects.toThrow();
    await expect(createAgentPresetHandler(db, {...VALID_BODY, name: ""})).rejects.toThrow();
    await expect(updateAgentPresetHandler(db, "x", {})).rejects.toThrow();
  });

  it("编辑时传坏工具名同样拒收，旧值不被覆盖", async () => {
    const db = emptyPiDatabase();
    const created = await createAgentPresetHandler(db, VALID_BODY);
    await expect(updateAgentPresetHandler(db, created.id, {
      toolNames: ["retiredTool"],
    })).rejects.toThrow();
    expect((await getAgentPreset(db, created.id))?.toolNames).toEqual(VALID_BODY.toolNames);
  });
});
