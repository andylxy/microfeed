/**
 * Pi 流式读（src/server/pi/piStream.ts）的纯数据测试（ADR-0083）。
 */

import {describe, expect, it} from "vitest";

import {buildStreamEvent, extractPartialParts, type PiLiveForStream} from "@/server/pi/piStream";

describe("extractPartialParts", () => {
  it("字符串 content 整体进正文，无思考", () => {
    expect(extractPartialParts("你好")).toEqual({thinking: "", text: "你好"});
  });

  it("数组 content：thinking 块进思考、text 块进正文、toolCall 丢", () => {
    const content = [
      {type: "thinking", thinking: "先想一步"},
      {type: "text", text: "答案"},
      {type: "toolCall", name: "x"},
    ];
    expect(extractPartialParts(content)).toEqual({thinking: "先想一步", text: "答案"});
  });

  it("多个同类型块顺序拼接（partial 增量累积）", () => {
    const content = [
      {type: "thinking", thinking: "a"},
      {type: "thinking", thinking: "b"},
      {type: "text", text: "1"},
      {type: "text", text: "2"},
    ];
    expect(extractPartialParts(content)).toEqual({thinking: "ab", text: "12"});
  });

  it("非字符串非数组 content 返回空", () => {
    expect(extractPartialParts(undefined)).toEqual({thinking: "", text: ""});
    expect(extractPartialParts(null)).toEqual({thinking: "", text: ""});
    expect(extractPartialParts(123)).toEqual({thinking: "", text: ""});
  });

  it("块缺字段或类型不符不计入", () => {
    const content = [{type: "thinking"}, {type: "text"}, {thinking: "x"}, null];
    expect(extractPartialParts(content)).toEqual({thinking: "", text: ""});
  });
});

describe("buildStreamEvent", () => {
  const liveWithPartial: PiLiveForStream = {
    generation: {message: {content: [{type: "thinking", thinking: "想"}, {type: "text", text: "答"}]}},
  };

  it("生成中（busy）：带 partial 全量快照，done=false", () => {
    const event = buildStreamEvent(liveWithPartial, true);
    expect(event).toEqual({
      busy: true,
      thinking: "想",
      text: "答",
      runFailure: null,
      done: false,
    });
  });

  it("生成中无 partial（思考未出）：thinking/text 空串", () => {
    const event = buildStreamEvent({generation: {message: null}}, true);
    expect(event).toEqual({busy: true, thinking: "", text: "", runFailure: null, done: false});
  });

  it("生成中带 runFailure：透传失败信息", () => {
    const live: PiLiveForStream = {runFailure: {reason: "model_error", message: "上游超时"}, generation: {message: null}};
    const event = buildStreamEvent(live, true);
    expect(event.runFailure).toEqual({reason: "model_error", message: "上游超时"});
    expect(event.done).toBe(false);
  });

  it("run 结束（done）：thinking/text 置空、done=true，最终内容交前端拉 entries", () => {
    const event = buildStreamEvent(liveWithPartial, false);
    expect(event).toEqual({busy: false, thinking: "", text: "", runFailure: null, done: true});
  });

  it("live 为 undefined（无 pi.live）：done 帧 runFailure 为 null", () => {
    expect(buildStreamEvent(undefined, false)).toEqual({
      busy: false,
      thinking: "",
      text: "",
      runFailure: null,
      done: true,
    });
  });
});
