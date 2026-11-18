/**
 * Pi 对话打字机纯逻辑（src/components/admin/pi/piTypewriter.ts）。
 *
 * 打字机只做视觉呈现：新 assistant 消息从 0 字逐步揭示到全文，历史消息
 * 初次加载即全文，空文本占位不留待揭示。这里用纯数据验证，不依赖浏览器
 * 或不稳定的本地 AI 后端。
 */

import {describe, expect, it} from "vitest";

import {
  advanceReveal,
  displayText,
  syncRevealProgress,
  TYPEWRITER_CHARS_PER_TICK,
} from "@/components/admin/pi/piTypewriter";

const entry = (id: string, role: string, text: string) => ({id, role, text});

describe("syncRevealProgress", () => {
  it("历史消息首次加载即全文，不重播打字机", () => {
    const fullText = "历史回复全文一二三";
    const entries = [entry("a1", "assistant", fullText)];
    const {revealed, seen} = syncRevealProgress(entries, {}, new Set(), true);
    expect(revealed).toEqual({a1: fullText.length});
    expect([...seen]).toEqual(["a1"]);
  });

  it("新出现的 assistant 消息从 0 开始逐字", () => {
    const entries = [entry("n1", "assistant", "这是新回复")];
    const {revealed} = syncRevealProgress(entries, {}, new Set(), false);
    expect(revealed).toEqual({n1: 0});
  });

  it("非 assistant 角色不进入揭示表", () => {
    const entries = [entry("u1", "user", "用户问题"), entry("s1", "system", "系统提示")];
    const {revealed, seen} = syncRevealProgress(entries, {}, new Set(), false);
    expect(revealed).toEqual({});
    expect(seen.size).toBe(0);
  });

  it("空文本 assistant 占位记 0 即满，不留待揭示", () => {
    const entries = [entry("tool", "assistant", "")];
    const {revealed} = syncRevealProgress(entries, {}, new Set(), false);
    expect(revealed).toEqual({tool: 0});
    // 空文本不会被 advanceReveal 判定为「有进度可做」
    expect(advanceReveal(entries, revealed)).toBe(revealed);
  });

  it("已见消息不被重置（轮询重复返回同一批）", () => {
    const entries = [entry("a1", "assistant", "已在逐字中")];
    const seen = new Set(["a1"]);
    const prev = {a1: 3};
    const {revealed, seen: nextSeen} = syncRevealProgress(entries, prev, seen, false);
    expect(revealed).toBe(prev);
    expect([...nextSeen]).toEqual(["a1"]);
  });

  it("混合：历史全文 + 新消息从 0", () => {
    const entries = [
      entry("old", "assistant", "旧回复"),
      entry("new", "assistant", "新回复"),
      entry("u", "user", "问题"),
    ];
    const {revealed} = syncRevealProgress(entries, {}, new Set(), true);
    expect(revealed).toEqual({old: "旧回复".length, new: "新回复".length});
  });
});

describe("advanceReveal", () => {
  it("每 tick 推进固定字符数，直到全文后停住", () => {
    const fullText = "一二三四五六七八九十";
    const entries = [entry("a1", "assistant", fullText)];
    let revealed: Record<string, number> = {a1: 0};
    const steps: number[] = [];
    for (let i = 0; i < 20; i++) {
      const next = advanceReveal(entries, revealed);
      steps.push(next.a1 ?? 0);
      revealed = next;
    }
    expect(steps[0]).toBe(TYPEWRITER_CHARS_PER_TICK);
    expect(steps[1]).toBe(TYPEWRITER_CHARS_PER_TICK * 2);
    expect(revealed.a1).toBe(fullText.length);
    // 到全文后返回同一引用，避免无谓 setState
    expect(advanceReveal(entries, revealed)).toBe(revealed);
  });

  it("多条消息同时推进，各自独立", () => {
    const entries = [
      entry("a1", "assistant", "第一条回复"),
      entry("a2", "assistant", "第二条回复"),
    ];
    const next = advanceReveal(entries, {a1: 0, a2: 0});
    expect(next.a1).toBe(TYPEWRITER_CHARS_PER_TICK);
    expect(next.a2).toBe(TYPEWRITER_CHARS_PER_TICK);
  });

  it("无 assistant 消息时返回同一引用", () => {
    const entries = [entry("u1", "user", "问题")];
    const revealed = {a1: 0};
    expect(advanceReveal(entries, revealed)).toBe(revealed);
  });
});

describe("displayText", () => {
  it("assistant 按揭示数截断", () => {
    const full = "一二三四五六七八九十";
    expect(displayText(entry("a1", "assistant", full), {a1: 4})).toBe("一二三四");
  });

  it("assistant 未在揭示表时显示全文（轮询异常也不能让回复看起来不存在）", () => {
    expect(displayText(entry("a1", "assistant", "回复"), {})).toBe("回复");
  });

  it("揭示数为 0 时才按打字机从空串开始", () => {
    expect(displayText(entry("a1", "assistant", "回复"), {a1: 0})).toBe("");
  });

  it("非 assistant 消息原样显示，不受揭示表影响", () => {
    expect(displayText(entry("u1", "user", "用户问题"), {})).toBe("用户问题");
  });

  it("按码点截断，不把 emoji 代理对切一半", () => {
    const full = "你好😀世界";
    expect(displayText(entry("a1", "assistant", full), {a1: 3})).toBe("你好😀");
    expect(displayText(entry("a1", "assistant", full), {a1: 4})).toBe("你好😀世");
  });
});
