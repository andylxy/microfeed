/**
 * agent 预设的 CRUD 与工具名白名单（ADR-0096）；全局默认指针（ADR-0098）；
 * 默认助手作为可编辑真实行（ADR-0099）、纳入两级工具管理（ADR-0101）。
 *
 * 覆盖七件容易退化的行为：
 * 1. 22 个唯一工具名之外的名字（含 ADR-0091 退役的判据工具名）直接 400，
 *    不让坏数据进库——否则到 configure() 阶段映射成空数组，工具全失；
 * 2. 重复工具名拒收；空名拒收（fast-fail）；空人设允许（只用共享底座）；
 * 3. 软删后列表与读取都不返回该行，但库里行仍在（不物理删）；
 * 4. 停用不校验其它字段，坏配置也能停掉；
 * 5. 全局默认恒为 0 或 1 行（DB 唯一索引 + 单批先清后置），默认行禁停用禁删除；
 * 6. 默认助手也只看 tool_names（两级模型无例外）；空勾选即零工具；只改名字不动工具列；
 * 7. 新建会话首条消息前套默认，已切过身份的会话不覆盖。
 */

import {describe, expect, it} from "vitest";

import {
  applyDefaultAgentIfNeeded,
  createAgentPresetHandler,
  deleteAgentPresetHandler,
  getBasePersonaHandler,
  listAgentOptionsHandler,
  listAgentPresetsHandler,
  requireAgentPreset,
  setDefaultAgentPresetHandler,
  toggleAgentPresetHandler,
  updateAgentPresetHandler,
  updateBasePersonaHandler,
} from "@/server/pi/agent-preset-handlers";
import {
  getAgentPreset,
  listAgentPresets,
} from "@/server/pi/agent-preset-store";
import {getBasePersona} from "@/server/pi/base-persona-store";
import {setToolEnabled} from "@/server/pi/tool-registry-store";
import {writeAgentIdentity} from "@/server/pi/agent-switch";
import {
  PI_EXECUTOR_TOOL_NAMES,
  PI_TOOL_CATEGORIES,
  PI_TOOL_NAMES,
  SYSTEM_PROMPT,
} from "@/server/pi/tools/registry";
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

/**
 * 复刻迁移 0222 插入的默认助手行（未应用 0228 前）：tool_scope='all'、tool_names='[]'。
 * ADR-0101 后读侧忽略 tool_scope，所以这行读出来是零工具；要测「升级后全量」
 * 的存量形态，用 seedMigratedDefaultRow()。
 */
async function seedDefaultRow(db: ReturnType<typeof emptyPiDatabase>): Promise<void> {
  await db.prepare(
    "INSERT INTO pi_agent_preset (id, name, description, instructions, tool_names, " +
      "tool_scope, default_key, enabled, created_at, updated_at) " +
      "VALUES ('pi-default', '默认助手', '', '', '[]', 'all', 'default', 1, ?, ?)",
  ).bind("2026-11-25 00:00:00", "2026-11-25 00:00:00").run();
}

/** 复刻迁移 0228 应用后的默认助手行：21 名快照 + custom，读侧给出全量 21。 */
async function seedMigratedDefaultRow(db: ReturnType<typeof emptyPiDatabase>): Promise<void> {
  await db.prepare(
    "INSERT INTO pi_agent_preset (id, name, description, instructions, tool_names, " +
      "tool_scope, default_key, enabled, created_at, updated_at) " +
      "VALUES ('pi-default', '默认助手', '', '', ?, 'custom', 'default', 1, ?, ?)",
  ).bind(JSON.stringify(PI_TOOL_NAMES), "2026-11-25 00:00:00", "2026-11-25 00:00:00").run();
}

describe("agent 预设 CRUD", () => {
  it("新建后能列出并读回，工具名原样保存", async () => {
    const db = emptyPiDatabase();
    const created = await createAgentPresetHandler(db, VALID_BODY);
    expect(created.name).toBe("中医助手");
    expect(created.toolNames).toEqual(["timeNow", "catalogGetFang", "catalogGetYao"]);
    expect(created.enabled).toBe(true);
    expect((await listAgentPresetsHandler(db)).entries).toHaveLength(1);
    // ADR-0100：底座人设独立读下发，且必须是代码底座原文（不是库内副本）。
    expect((await getBasePersonaHandler(db)).basePrompt).toBe(SYSTEM_PROMPT);
    expect((await getAgentPreset(db, created.id))?.instructions).toBe(VALID_BODY.instructions);
  });

  it("23 个唯一工具名全部可勾选", async () => {
    const db = emptyPiDatabase();
    const all = [...new Set([...PI_TOOL_NAMES, ...PI_EXECUTOR_TOOL_NAMES])];
    expect(all).toHaveLength(23);
    const created = await createAgentPresetHandler(db, {
      ...VALID_BODY,
      toolNames: all,
    });
    expect(created.toolNames).toHaveLength(23);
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
    // ADR-0097 红线：编辑角色窄端点绝不下发底座人设（响应顶层也不带）。
    expect("basePrompt" in (await listAgentOptionsHandler(db))).toBe(false);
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

  it("空名拒收；空人设允许（只用共享底座）", async () => {
    const db = emptyPiDatabase();
    await expect(createAgentPresetHandler(db, {...VALID_BODY, name: ""})).rejects.toThrow();
    await expect(updateAgentPresetHandler(db, "x", {})).rejects.toThrow();
    const created = await createAgentPresetHandler(db, {...VALID_BODY, instructions: ""});
    expect(created.instructions).toBe("");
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

describe("agents 页可用工具（用户 2026-11-26：按 tools 页启用来加载 + 分类显示）", () => {
  it("下发对话 21 个工具，带分类与规范顺序，不含执行器专用名 writeTaskUpdate", async () => {
    const db = emptyPiDatabase();
    const {availableTools, categoryOrder} = await listAgentPresetsHandler(db);

    expect(availableTools.map((tool) => tool.name).sort()).toEqual([...PI_TOOL_NAMES].sort());
    expect(availableTools.every((tool) => tool.description.length > 0)).toBe(true);
    expect(availableTools.every((tool) => tool.category.length > 0)).toBe(true);
    expect(availableTools.map((tool) => tool.name)).not.toContain("writeTaskUpdate");
    expect(categoryOrder).toEqual(PI_TOOL_CATEGORIES.map((category) => category.key));
  });

  it("全局禁用的工具从 availableTools 消失（与 tools 页同一口径）", async () => {
    const db = emptyPiDatabase();
    await setToolEnabled(db, "catalogGetBook", false);
    await setToolEnabled(db, "writeTaskComplete", false);

    const {availableTools} = await listAgentPresetsHandler(db);
    const names = availableTools.map((tool) => tool.name);
    expect(names).not.toContain("catalogGetBook");
    expect(names).not.toContain("writeTaskComplete");
    expect(names).toHaveLength(PI_TOOL_NAMES.length - 2);
  });

  it("存量预设勾了后来被禁用的工具：保存值不动，availableTools 里也不出现", async () => {
    const db = emptyPiDatabase();
    const preset = await createAgentPresetHandler(db, VALID_BODY);
    await setToolEnabled(db, "catalogGetFang", false);

    const {availableTools, entries} = await listAgentPresetsHandler(db);
    expect(availableTools.map((tool) => tool.name)).not.toContain("catalogGetFang");
    // 存量勾选保持不变（不偷偷改用户数据），resolve 阶段对禁用名静默跳过。
    expect(entries.find((entry) => entry.id === preset.id)?.toolNames)
      .toContain("catalogGetFang");
  });
});

describe("全局默认指针（ADR-0098）", () => {
  it("空库没有任何预设行，列表与下拉都为空", async () => {
    const db = emptyPiDatabase();
    const {entries} = await listAgentPresetsHandler(db);
    // ADR-0099 起默认助手是一条真实行，由迁移 0222 插入，不再由 handler 合成。
    expect(entries).toHaveLength(0);
    expect((await listAgentOptionsHandler(db)).entries).toHaveLength(0);
  });

  it("设为默认后默认标记落在目标行，且该行从下拉里隐去", async () => {
    const db = emptyPiDatabase();
    const target = await createAgentPresetHandler(db, VALID_BODY);
    await setDefaultAgentPresetHandler(db, target.id);

    const {entries} = await listAgentPresetsHandler(db);
    expect(entries[0]?.id).toBe(target.id);
    expect(entries[0]?.isDefault).toBe(true);
    // 下拉首项「默认助手」代表默认行，再列一次会出现两个同名选项。
    expect((await listAgentOptionsHandler(db)).entries).toHaveLength(0);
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

describe("默认助手行（ADR-0099 / ADR-0101）", () => {
  it("迁移后的默认行读出全量 21，人设附加段为空", async () => {
    const db = emptyPiDatabase();
    await seedMigratedDefaultRow(db);
    const preset = await getAgentPreset(db, "pi-default");
    expect(preset?.isDefault).toBe(true);
    expect(preset?.instructions).toBe("");
    expect(preset?.toolNames).toEqual([...PI_TOOL_NAMES]);
  });

  it("可以改名字与人设，改完仍是默认行", async () => {
    const db = emptyPiDatabase();
    await seedDefaultRow(db);
    const updated = await updateAgentPresetHandler(db, "pi-default", {
      name: "总助手",
      instructions: "优先查典籍",
    });
    expect(updated.name).toBe("总助手");
    expect(updated.instructions).toBe("优先查典籍");
    expect(updated.isDefault).toBe(true);
  });

  it("默认助手也只看 tool_names：迁移后的行读出全量 21（ADR-0101）", async () => {
    const db = emptyPiDatabase();
    await seedMigratedDefaultRow(db);
    const preset = await getAgentPreset(db, "pi-default");
    expect(preset?.toolNames).toEqual([...PI_TOOL_NAMES]);
    expect(preset?.isDefault).toBe(true);
  });

  it("默认助手空勾选即零工具，两级模型无例外（ADR-0101）", async () => {
    const db = emptyPiDatabase();
    await seedDefaultRow(db);
    const preset = await getAgentPreset(db, "pi-default");
    expect(preset?.toolNames).toEqual([]);
  });

  it("只改名字不碰工具列，显式提交后精确按勾选装配", async () => {
    const db = emptyPiDatabase();
    await seedMigratedDefaultRow(db);
    await updateAgentPresetHandler(db, "pi-default", {name: "总助手"});
    const unchanged = await db.prepare(
      "SELECT tool_names FROM pi_agent_preset WHERE id = ?",
    ).bind("pi-default").first();
    expect(unchanged?.tool_names).toBe(JSON.stringify(PI_TOOL_NAMES));
    const updated = await updateAgentPresetHandler(db, "pi-default", {
      toolNames: ["timeNow", "catalogGetFang"],
    });
    expect(updated.toolNames).toEqual(["timeNow", "catalogGetFang"]);
    const row = await db.prepare(
      "SELECT tool_scope FROM pi_agent_preset WHERE id = ?",
    ).bind("pi-default").first();
    expect(row?.tool_scope).toBe("custom");
  });

  it("默认行仍不能停用、不能删除", async () => {
    const db = emptyPiDatabase();
    await seedDefaultRow(db);
    await expect(toggleAgentPresetHandler(db, "pi-default", {enabled: false})).rejects.toThrow();
    await expect(deleteAgentPresetHandler(db, "pi-default")).rejects.toThrow();
    expect((await getAgentPreset(db, "pi-default"))?.enabled).toBe(true);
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

describe("共享底座人设（ADR-0100）", () => {
  it("库无行时 getBasePersona 返回 null，独立读回落代码常量 SYSTEM_PROMPT", async () => {
    const db = emptyPiDatabase();
    expect(await getBasePersona(db)).toBeNull();
    const {basePrompt} = await getBasePersonaHandler(db);
    expect(basePrompt).toBe(SYSTEM_PROMPT);
    expect(basePrompt).toContain("个人助手");
  });

  it("保存后读到新值，独立读返回库值而非代码常量", async () => {
    const db = emptyPiDatabase();
    await updateBasePersonaHandler(db, {instructions: "在线维护的底座人设"});
    expect(await getBasePersona(db)).toBe("在线维护的底座人设");
    const {basePrompt} = await getBasePersonaHandler(db);
    expect(basePrompt).toBe("在线维护的底座人设");
  });

  it("空串合法 = 主动清空底座（读侧不再回落代码常量）", async () => {
    const db = emptyPiDatabase();
    await updateBasePersonaHandler(db, {instructions: ""});
    expect(await getBasePersona(db)).toBe("");
    expect((await getBasePersonaHandler(db)).basePrompt).toBe("");
  });

  it("缺字段或超长拒收（fast-fail，不静默截断）", async () => {
    const db = emptyPiDatabase();
    await expect(updateBasePersonaHandler(db, {})).rejects.toThrow();
    await expect(
      updateBasePersonaHandler(db, {instructions: "x".repeat(20001)}),
    ).rejects.toThrow();
    // 直接调 store 层也拒超长吗？store 不校验（校验在 handler 的 Zod），这里只证 handler 拦。
    expect(await getBasePersona(db)).toBeNull();
  });

  it("重复保存走 UPSERT，仍只有一行（id='base'）", async () => {
    const db = emptyPiDatabase();
    await updateBasePersonaHandler(db, {instructions: "第一版"});
    await updateBasePersonaHandler(db, {instructions: "第二版"});
    expect(await getBasePersona(db)).toBe("第二版");
    const rows = await db.prepare("SELECT COUNT(*) AS n FROM pi_agent_base_persona").first();
    expect(Number(rows?.n)).toBe(1);
  });
});
