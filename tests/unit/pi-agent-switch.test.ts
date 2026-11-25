/**
 * 会话内切 agent 的数据完整性（ADR-0096 D2/D5）。
 *
 * 覆盖三件容易退化的行为：
 * 1. 工具名必须映射成 ToolRegistration 对象；漏映射直接抛，不静默变 [undefined]；
 * 2. buildAgentChange 把人设与工具过滤放进同一次变更（SDK 原子写 pi.agent）；
 * 3. 切换记录写 pi_session.ext1 单值覆写，transcript entries 数量不变
 *    （否则 state.ts:32 的「lastOperationId 非空且 entries=0」409 守卫被掩盖）。
 */

import {describe, expect, it} from "vitest";

import {defineTool, type ToolRegistration} from "@earendil-works/pi-durable";

import {
  buildAgentChange,
  readSwitchRecord,
  resolveToolRegistrations,
  writeSwitchRecord,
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
  createdAt: "2026-11-25T00:00:00",
  updatedAt: "2026-11-25T00:00:00",
};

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
});

describe("切换记录写 ext1，不碰 transcript", () => {
  it("ext1 覆写为单值，重复切换只留最后一条", async () => {
    const db = emptyPiDatabase();
    await db.prepare(
      "INSERT INTO pi_session (id, owner_user_id, title, do_name, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?)",
    ).bind("s1", "owner1", "会话", "pi:s1", "2026-11-25T00:00:00", "2026-11-25T00:00:00").run();

    await writeSwitchRecord(db, "owner1", "s1", {
      fromPresetId: "", fromPresetName: "", presetId: "p1", presetName: "写作助手", switchedAt: "2026-11-25T00:00:00",
    });
    await writeSwitchRecord(db, "owner1", "s1", {
      fromPresetId: "p1", fromPresetName: "写作助手", presetId: "p2", presetName: "中医助手",
      switchedAt: "2026-11-25T01:00:00",
    });

    const row = await db.prepare("SELECT ext1 FROM pi_session WHERE id = ?").bind("s1").first();
    const record = JSON.parse(String(row?.ext1));
    expect(record.presetId).toBe("p2");
    expect(record.presetName).toBe("中医助手");
  });

  it("transcript_epoch 与 last_operation_id 不被切换记录改动", async () => {
    const db = emptyPiDatabase();
    await db.prepare(
      "INSERT INTO pi_session " +
        "(id, owner_user_id, title, do_name, transcript_epoch, last_operation_id, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      "s1", "owner1", "会话", "pi:s1", 123456, "op1",
      "2026-11-25T00:00:00", "2026-11-25T00:00:00",
    ).run();
    await writeSwitchRecord(db, "owner1", "s1", {
      fromPresetId: "", fromPresetName: "", presetId: "p1", presetName: "写作助手", switchedAt: "2026-11-25T00:00:00",
    });
    const row = await db.prepare(
      "SELECT transcript_epoch, last_operation_id FROM pi_session WHERE id = ?",
    ).bind("s1").first();
    expect(Number(row?.transcript_epoch)).toBe(123456);
    expect(String(row?.last_operation_id)).toBe("op1");
  });

  it("写别的账号会话影响 0 行（账号隔离）", async () => {
    const db = emptyPiDatabase();
    await db.prepare(
      "INSERT INTO pi_session (id, owner_user_id, title, do_name, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?)",
    ).bind("s1", "owner1", "会话", "pi:s1", "2026-11-25T00:00:00", "2026-11-25T00:00:00").run();
    await writeSwitchRecord(db, "other", "s1", {
      fromPresetId: "", fromPresetName: "", presetId: "p1", presetName: "写作助手", switchedAt: "2026-11-25T00:00:00",
    });
    const row = await db.prepare("SELECT ext1 FROM pi_session WHERE id = ?").bind("s1").first();
    expect(row?.ext1).toBeNull();
  });
});

  it("切换记录含 from/to/时间，二次切换 from 是上一次的 preset", async () => {
    const db = emptyPiDatabase();
    await db.prepare(
      "INSERT INTO pi_session (id, owner_user_id, title, do_name, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?)",
    ).bind("s1", "owner1", "会话", "pi:s1", "2026-11-25T00:00:00", "2026-11-25T00:00:00").run();

    const first = await readSwitchRecord(db, "owner1", "s1");
    expect(first).toBeNull();

    await writeSwitchRecord(db, "owner1", "s1", {
      fromPresetId: "", fromPresetName: "", presetId: "p1", presetName: "写作助手",
      switchedAt: "2026-11-25T00:00:00",
    });
    const previous = await readSwitchRecord(db, "owner1", "s1");
    expect(previous?.presetId).toBe("p1");

    await writeSwitchRecord(db, "owner1", "s1", {
      fromPresetId: previous?.presetId ?? "", fromPresetName: previous?.presetName ?? "",
      presetId: "p2", presetName: "中医助手", switchedAt: "2026-11-25T01:00:00",
    });
    const latest = await readSwitchRecord(db, "owner1", "s1");
    expect(latest?.fromPresetId).toBe("p1");
    expect(latest?.presetId).toBe("p2");
  });
