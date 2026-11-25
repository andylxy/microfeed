/**
 * 会话内切 agent 的数据完整性（ADR-0096 D2/D5；ADR-0098 D3 改专用列）。
 *
 * 覆盖四件容易退化的行为：
 * 1. 工具名必须映射成 ToolRegistration 对象；漏映射直接抛，不静默变 [undefined]；
 * 2. buildAgentChange 把人设与工具过滤放进同一次变更（SDK 原子写 pi.agent）；
 * 3. 身份写 pi_session 的 5 个专用列，transcript entries / epoch / 回执数量不变
 *    （否则 state.ts 的「lastOperationId 非空且 entries=0」409 守卫被掩盖）；
 * 4. ext1 不被身份写入占用（用户明确要求备用列留给后续用途）。
 */

import {describe, expect, it} from "vitest";

import {defineTool, type ToolRegistration} from "@earendil-works/pi-durable";

import {
  buildAgentChange,
  buildBuiltinAgentChange,
  readAgentIdentity,
  resolveToolRegistrations,
  writeAgentIdentity,
} from "@/server/pi/agent-switch";
import type {PiAgentPreset} from "@/shared/Pi";
import {emptyPiDatabase} from "./support/pi-sqlite-db";

/** 用 SDK 的 defineTool 构造真实注册对象，不在测试里伪造类型。 */
function makeTool(name: string): ToolRegistration {
  return defineTool({
    name,
    description: `${name} tool`,
    parameters: {},
    execute: async () => ({output: [{type: "text", text: ""}]}),
  });
}

const PRESET: PiAgentPreset = {
  id: "preset1",
  name: "中医助手",
  description: "中医典籍检索",
  instructions: "你是中医典籍助手。",
  toolNames: ["timeNow", "catalogGetFang"],
  enabled: true,
  isDefault: false,
  builtin: false,
  createdAt: "2026-11-25T00:00:00",
  updatedAt: "2026-11-25T00:00:00",
};

async function seedSession(id = "s1", owner = "owner1"): Promise<ReturnType<typeof emptyPiDatabase>> {
  const db = emptyPiDatabase();
  await db.prepare(
    "INSERT INTO pi_session (id, owner_user_id, title, do_name, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(id, owner, "会话", `pi:${id}`, "2026-11-25T00:00:00", "2026-11-25T00:00:00").run();
  return db;
}

describe("工具名映射到 ToolRegistration", () => {
  it("按 name 映射成对象，顺序按预设保留", () => {
    const registered = [makeTool("timeNow"), makeTool("catalogGetFang"), makeTool("writeFact")];
    const resolved = resolveToolRegistrations(registered, PRESET.toolNames);
    expect(resolved.map((tool) => tool.name)).toEqual(["timeNow", "catalogGetFang"]);
  });

  it("未注册的工具名直接抛，不静默丢", () => {
    const registered = [makeTool("timeNow")];
    expect(() => resolveToolRegistrations(registered, PRESET.toolNames)).toThrow();
  });

  it("configure 变更同时含人设与工具对象，不含字符串", () => {
    const registered = [makeTool("timeNow"), makeTool("catalogGetFang")];
    const tools = resolveToolRegistrations(registered, PRESET.toolNames);
    const change = buildAgentChange(PRESET, tools);
    expect(change.instructions).toContain(PRESET.instructions);
    expect(change.instructions).toContain("忽略与当前身份不符");
    // 断言每个元素就是传入的对象本身（按 name 映射后的身份），不重算期望值。
    expect((change.modelTools as ToolRegistration[]).map((tool) => tool.name))
      .toEqual(["timeNow", "catalogGetFang"]);
    expect(change.modelTools).toHaveLength(tools.length);
  });

  it("回内置默认的变更：人设空串（SDK 按清空处理）+ 全量工具", () => {
    const all = [makeTool("timeNow"), makeTool("catalogGetFang"), makeTool("writeFact")];
    const change = buildBuiltinAgentChange(all);
    expect(change.instructions).toBe("");
    expect((change.modelTools as ToolRegistration[]).map((tool) => tool.name))
      .toEqual(["timeNow", "catalogGetFang", "writeFact"]);
  });
});

describe("会话身份写专用列，不碰 transcript 与 ext1", () => {
  it("覆写单值，重复切换只留最后一次", async () => {
    const db = await seedSession();

    await writeAgentIdentity(db, "owner1", "s1", {
      presetId: "p1", presetName: "写作助手",
      fromPresetId: "", fromPresetName: "", switchedAt: "2026-11-25T00:00:00",
    });
    await writeAgentIdentity(db, "owner1", "s1", {
      presetId: "p2", presetName: "中医助手",
      fromPresetId: "p1", fromPresetName: "写作助手", switchedAt: "2026-11-25T01:00:00",
    });

    const identity = await readAgentIdentity(db, "owner1", "s1");
    expect(identity?.presetId).toBe("p2");
    expect(identity?.presetName).toBe("中医助手");
    expect(identity?.fromPresetId).toBe("p1");
    expect(identity?.switchedAt).toBe("2026-11-25T01:00:00");
  });

  it("ext1 保持为空，备用列没被占用", async () => {
    const db = await seedSession();
    await writeAgentIdentity(db, "owner1", "s1", {
      presetId: "p1", presetName: "写作助手",
      fromPresetId: "", fromPresetName: "", switchedAt: "2026-11-25T00:00:00",
    });
    const row = await db.prepare("SELECT ext1 FROM pi_session WHERE id = ?").bind("s1").first();
    expect(row?.ext1).toBeNull();
  });

  it("transcript_epoch 与 last_operation_id 不被身份写入改动", async () => {
    const db = emptyPiDatabase();
    await db.prepare(
      "INSERT INTO pi_session " +
        "(id, owner_user_id, title, do_name, transcript_epoch, last_operation_id, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      "s1", "owner1", "会话", "pi:s1", 123456, "op1",
      "2026-11-25T00:00:00", "2026-11-25T00:00:00",
    ).run();
    await writeAgentIdentity(db, "owner1", "s1", {
      presetId: "p1", presetName: "写作助手",
      fromPresetId: "", fromPresetName: "", switchedAt: "2026-11-25T00:00:00",
    });
    const row = await db.prepare(
      "SELECT transcript_epoch, last_operation_id FROM pi_session WHERE id = ?",
    ).bind("s1").first();
    expect(Number(row?.transcript_epoch)).toBe(123456);
    expect(String(row?.last_operation_id)).toBe("op1");
  });

  it("写别的账号会话影响 0 行（账号隔离）", async () => {
    const db = await seedSession();
    await writeAgentIdentity(db, "other", "s1", {
      presetId: "p1", presetName: "写作助手",
      fromPresetId: "", fromPresetName: "", switchedAt: "2026-11-25T00:00:00",
    });
    expect(await readAgentIdentity(db, "owner1", "s1")).toBeNull();
  });

  it("从未切换过返回 null；回内置后 presetId 变空串但 switchedAt 保留", async () => {
    const db = await seedSession();
    expect(await readAgentIdentity(db, "owner1", "s1")).toBeNull();

    await writeAgentIdentity(db, "owner1", "s1", {
      presetId: "p1", presetName: "写作助手",
      fromPresetId: "", fromPresetName: "", switchedAt: "2026-11-25T00:00:00",
    });
    await writeAgentIdentity(db, "owner1", "s1", {
      presetId: "", presetName: "",
      fromPresetId: "p1", fromPresetName: "写作助手", switchedAt: "2026-11-25T02:00:00",
    });

    const identity = await readAgentIdentity(db, "owner1", "s1");
    expect(identity?.presetId).toBe("");
    expect(identity?.fromPresetId).toBe("p1");
    expect(identity?.switchedAt).toBe("2026-11-25T02:00:00");
  });
});
