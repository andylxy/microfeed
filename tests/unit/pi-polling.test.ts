/**
 * Pi 对话轮询裁决（src/components/admin/pi/piPolling.ts）的纯数据测试。
 */

import {describe, expect, it} from "vitest";

import {shouldStopOnTranscriptMissing, shouldStopPolling} from "@/components/admin/pi/piPolling";

const base = {
  now: 10_000,
  pollUntil: 55_000,
  busy: false,
  pendingCount: 0,
  replyLanded: false,
};

describe("shouldStopPolling", () => {
  it("生成中绝不停表，即使宽限窗早已过期", () => {
    expect(shouldStopPolling({...base, now: 90_000, busy: true})).toBe(false);
  });

  it("有 pending 操作时绝不停表", () => {
    expect(shouldStopPolling({...base, now: 90_000, pendingCount: 1})).toBe(false);
  });

  it("空闲且新回复已落盘时立即停", () => {
    expect(shouldStopPolling({...base, replyLanded: true})).toBe(true);
  });

  it("空闲但回复未落盘时等宽限窗到期", () => {
    expect(shouldStopPolling(base)).toBe(false);
    expect(shouldStopPolling({...base, now: 55_000})).toBe(true);
  });

  it("没有提交在途（pollUntil=0）的历史会话第二次轮询即停", () => {
    expect(shouldStopPolling({...base, pollUntil: 0})).toBe(true);
  });
});

describe("shouldStopOnTranscriptMissing", () => {
  it("宽限窗内 409 是瞬态，续轮询", () => {
    expect(shouldStopOnTranscriptMissing(20_000, 55_000)).toBe(false);
  });

  it("超窗 409 停表并提示", () => {
    expect(shouldStopOnTranscriptMissing(56_000, 55_000)).toBe(true);
  });
});
