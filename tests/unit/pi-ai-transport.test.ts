/**
 * Workers AI 双通道判据（ADR-0081 D7）。覆盖四件事：
 * 1. token 无 / 纯空格 → binding（生产默认）；
 * 2. token 与 accountId 双非空 → rest；
 * 3. token 有但 accountId 空（缺失或纯空格）→ 抛 aiNotConfigured，不回落 binding；
 * 4. token 前后空白被 trim 后原值透传给 createAI（不发 `Bearer  tok` 双空格）。
 */

import {beforeEach, describe, expect, it, vi} from "vitest";

import {createAI} from "agents/models/pi-ai";

import {createPiAI} from "@/server/pi/ai-transport";

// 拦截 createAI，既能断言分支结果，也能看到传给 SDK 的实参（验 trim 后透传）。
vi.mock("agents/models/pi-ai", () => ({createAI: vi.fn()}));

const mockCreateAI = vi.mocked(createAI);

/** 最小 AI binding 桩：mock 后 createAI 不校验 binding，只保留形状。 */
function envOf(extra: Record<string, unknown>): Env {
  return {AI: {run: async () => ({})}, ...extra} as unknown as Env;
}

beforeEach(() => {
  mockCreateAI.mockClear();
});

describe("createPiAI 通道判据（ADR-0081 D7）", () => {
  it("token 无 + accountId 有 → binding", () => {
    expect(createPiAI(envOf({MICROFEED_CLOUDFLARE_ACCOUNT_ID: "acc"})).transport).toBe("binding");
  });

  it("token 非空 + accountId 非空 → rest", () => {
    const env = envOf({PI_CLOUDFLARE_API_TOKEN: "tok", MICROFEED_CLOUDFLARE_ACCOUNT_ID: "acc"});
    expect(createPiAI(env).transport).toBe("rest");
  });

  it("token 非空 + accountId 缺失 → 抛 aiNotConfigured（不回落 binding）", () => {
    let caught: unknown;
    try {
      createPiAI(envOf({PI_CLOUDFLARE_API_TOKEN: "tok"}));
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({i18nKey: "errors.pi.aiNotConfigured"});
  });

  it("token 纯空格 + accountId 有 → binding（trim 后视为空）", () => {
    const env = envOf({PI_CLOUDFLARE_API_TOKEN: "   ", MICROFEED_CLOUDFLARE_ACCOUNT_ID: "acc"});
    expect(createPiAI(env).transport).toBe("binding");
  });

  it("accountId 纯空格 + token 非空 → 抛（trim 后 accountId 空）", () => {
    const env = envOf({PI_CLOUDFLARE_API_TOKEN: "tok", MICROFEED_CLOUDFLARE_ACCOUNT_ID: "  "});
    expect(() => createPiAI(env)).toThrow();
  });

  it("token/accountId 带首尾空格 → trim 后原值透传给 createAI", () => {
    const env = envOf({PI_CLOUDFLARE_API_TOKEN: " tok ", MICROFEED_CLOUDFLARE_ACCOUNT_ID: " acc "});
    expect(createPiAI(env).transport).toBe("rest");
    expect(mockCreateAI).toHaveBeenCalledWith({accountId: "acc", apiToken: "tok"});
  });
});
