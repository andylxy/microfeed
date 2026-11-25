/**
 * agent 预设的 CRUD 与工具名白名单（ADR-0096）；全局默认指针与内置条目（ADR-0098）。
 *
 * 覆盖六件容易退化的行为：
 * 1. 22 个唯一工具名之外的名字（含 ADR-0091 退役的判据工具名）直接 400，
 *    不让坏数据进库——否则到 configure() 阶段映射成空数组，工具全失；
 * 2. 重复工具名拒收；空人设 / 空名拒收（fast-fail）；
 * 3. 软删后列表与读取都不返回该行，但库里行仍在（不物理删）；
 * 4. 停用不校验其它字段，坏配置也能停掉；
 * 5. 全局默认恒为 0 或 1 行（DB 唯一索引 + 单批先清后置），默认行禁停用禁删除；
 * 6. 新建会话首条消息前套默认，已切过身份的会话不覆盖。
 */

import {describe, expect, it} from "vitest";

import {
  applyDefaultAgentIfNeeded,
  createAgentPresetHandler,
  deleteAgentPresetHandler,
  listAgentOptionsHandler,
  listAgentPresetsHandler,
  requireAgentPreset,
  setDefaultAgentPresetHandler,
  toggleAgentPresetHandler,
  updateAgentPresetHandler,
} from "@/server/pi/agent-preset-handlers";
import {
  getAgentPreset,
  listAgentPresets,
} from "@/server/pi/agent-preset-store";
import {writeAgentIdentity} from "@/server/pi/agent-switch";
import {PI_EXECUTOR_TOOL_NAMES, PI_TOOL_NAMES} from "@/server/pi/tools/registry";
import type {PiAgentPreset} from "@/shared/Pi";
import {emptyPiDatabase} from "./support/pi-sqlite-db";

const VALID_BODY = {
  name: "中医助手",
  description: "中医典籍检索",
  instructions: "你是中医典籍助手，回答先查方剂再下结论。",
  toolNames: ["timeNow", "catalogGetFang", "catalogGetYao"],
};

/** 记录 setAgent 调用的桩；只声明用到的方法，与 AgentSetter 结构匹配。 */
function fakeStub() {
  const calls: {ownerUserId: string; sessionId: string; preset: PiAgentPreset}[] = [];
  return {
    calls,
    setAgent: async (ownerUserId: string, sessionId: string, preset: PiAgentPreset) => {
      calls.push({ownerUserId, sessionId, preset});
    },
  };
}

async function seedSession(db: ReturnType<typeof emptyPiDatabase>, id = "s1"): Promise<void> {
  await db.prepare(
    "INSERT INTO pi_session (id, owner_user_id, title, do_name, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(id, "owner1", "会话", `pi:${id}`, "2026-11-25T00:00:00", "2026-11-25T00:00:00").run();
}

describe("agent 预设 CRUD", () => {
  it("新建后能列出并读回，工具名原样保存", async () => {
    const db = emptyPiDatabase();
    const created = await createAgentPresetHandler(db, VALID_BODY);
    expect(created.name).toBe("中医助手");
    expect(created.toolNames).toEqual(["timeNow", "catalogGetFang", "catalogGetYao"]);
    expect(created.enabled).toBe(true);
    expect((await listAgentPresetsHandler(db)).entries.filter((entry) => !entry.builtin))
      .toHaveLength(1);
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
    // 全量列表仍能看到停用的那条（管理页要能重新启用），软删两条都看不到；
    // 列表首位是合成的内置默认条目，不计入预设数。
    expect((await listAgentPresetsHandler(db)).entries.filter((entry) => !entry.builtin))
      .toHaveLength(2);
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

describe("全局默认指针（ADR-0098）", () => {
  it("空库列表只有内置条目，且它被标成当前默认", async () => {
    const db = emptyPiDatabase();
    const {entries} = await listAgentPresetsHandler(db);
    expect(entries).toHaveLength(1);
    const builtin = entries[0];
    if (!builtin) throw new Error("列表首位应是内置默认条目");
    expect(builtin.builtin).toBe(true);
    expect(builtin.id).toBe("");
    expect(builtin.isDefault).toBe(true);
    // 内置默认的工具就是对话全量集，不复制执行器专用工具。
    expect(builtin.toolNames).toEqual([...PI_TOOL_NAMES]);
  });

  it("设为默认后内置条目让位，默认行带 isDefault 且下拉能读到", async () => {
    const db = emptyPiDatabase();
    const target = await createAgentPresetHandler(db, VALID_BODY);
    await setDefaultAgentPresetHandler(db, target.id);

    const {entries} = await listAgentPresetsHandler(db);
    expect(entries[0]?.builtin).toBe(true);
    expect(entries[0]?.isDefault).toBe(false);
    expect(entries[1]?.id).toBe(target.id);
    expect(entries[1]?.isDefault).toBe(true);
    expect((await listAgentOptionsHandler(db)).defaultPreset?.id).toBe(target.id);
  });

  it("换默认是单批先清后置，库里恒为一行默认", async () => {
    const db = emptyPiDatabase();
    const first = await createAgentPresetHandler(db, {...VALID_BODY, name: "甲"});
    const second = await createAgentPresetHandler(db, {...VALID_BODY, name: "乙"});
    await setDefaultAgentPresetHandler(db, first.id);
    await setDefaultAgentPresetHandler(db, second.id);
    const row = await db.prepare(
      "SELECT COUNT(*) AS n FROM pi_agent_preset WHERE default_key = 'default'",
    ).first();
    expect(Number(row?.n)).toBe(1);
    expect((await getAgentPreset(db, first.id))?.isDefault).toBe(false);
    expect((await getAgentPreset(db, second.id))?.isDefault).toBe(true);
  });

  it("唯一索引在 DB 级拦住第二条默认（绕过 handler 也插不进去）", async () => {
    const db = emptyPiDatabase();
    const first = await createAgentPresetHandler(db, {...VALID_BODY, name: "甲"});
    const second = await createAgentPresetHandler(db, {...VALID_BODY, name: "乙"});
    await db.prepare("UPDATE pi_agent_preset SET default_key = 'default' WHERE id = ?")
      .bind(first.id).run();
    await expect(
      db.prepare("UPDATE pi_agent_preset SET default_key = 'default' WHERE id = ?")
        .bind(second.id).run(),
    ).rejects.toThrow();
  });

  it("停用的预设不能被设为默认", async () => {
    const db = emptyPiDatabase();
    const created = await createAgentPresetHandler(db, VALID_BODY);
    await toggleAgentPresetHandler(db, created.id, {enabled: false});
    await expect(setDefaultAgentPresetHandler(db, created.id)).rejects.toThrow();
  });

  it("默认行不能停用、不能删除", async () => {
    const db = emptyPiDatabase();
    const created = await createAgentPresetHandler(db, VALID_BODY);
    await setDefaultAgentPresetHandler(db, created.id);
    await expect(toggleAgentPresetHandler(db, created.id, {enabled: false})).rejects.toThrow();
    await expect(deleteAgentPresetHandler(db, created.id)).rejects.toThrow();
    // 守卫拒了之后行仍在、默认标记没丢。
    const current = await getAgentPreset(db, created.id);
    expect(current?.enabled).toBe(true);
    expect(current?.isDefault).toBe(true);
  });

  it("设为默认对不存在的 id 返回 404（null）", async () => {
    const db = emptyPiDatabase();
    await expect(setDefaultAgentPresetHandler(db, "nope")).rejects.toThrow();
  });
});

describe("新建会话首条消息前套全局默认（ADR-0098 D4）", () => {
  it("没有默认预设时什么都不做", async () => {
    const db = emptyPiDatabase();
    await seedSession(db);
    const stub = fakeStub();
    await applyDefaultAgentIfNeeded(db, "owner1", "s1", stub);
    expect(stub.calls).toHaveLength(0);
  });

  it("有默认预设时调一次 setAgent，参数是默认行", async () => {
    const db = emptyPiDatabase();
    await seedSession(db);
    const preset = await createAgentPresetHandler(db, VALID_BODY);
    await setDefaultAgentPresetHandler(db, preset.id);
    const stub = fakeStub();
    await applyDefaultAgentIfNeeded(db, "owner1", "s1", stub);
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]).toMatchObject({
      ownerUserId: "owner1",
      sessionId: "s1",
      preset: {id: preset.id},
    });
  });

  it("已切过身份的会话不被默认覆盖", async () => {
    const db = emptyPiDatabase();
    await seedSession(db);
    const preset = await createAgentPresetHandler(db, VALID_BODY);
    await setDefaultAgentPresetHandler(db, preset.id);
    await writeAgentIdentity(db, "owner1", "s1", {
      presetId: "otherPreset",
      presetName: "手工选的",
      fromPresetId: "",
      fromPresetName: "",
      switchedAt: "2026-11-25T00:00:00",
    });
    const stub = fakeStub();
    await applyDefaultAgentIfNeeded(db, "owner1", "s1", stub);
    expect(stub.calls).toHaveLength(0);
  });

  it("默认行被软删（绕过守卫）时按无默认处理", async () => {
    const db = emptyPiDatabase();
    await seedSession(db);
    const preset = await createAgentPresetHandler(db, VALID_BODY);
    await setDefaultAgentPresetHandler(db, preset.id);
    await db.prepare("UPDATE pi_agent_preset SET deleted_at = ? WHERE id = ?")
      .bind("2026-11-25T03:00:00", preset.id).run();
    const stub = fakeStub();
    await applyDefaultAgentIfNeeded(db, "owner1", "s1", stub);
    expect(stub.calls).toHaveLength(0);
  });
});
