import {env} from "cloudflare:workers";
import type {APIContext} from "astro";
import {afterEach, describe, expect, it} from "vitest";

import {GET as modelsGet} from "@/pages/[adminPath]/ajax/pi/models";
import {POST as continuePost} from "@/pages/[adminPath]/ajax/pi/[sessionId]/continue";
import {POST as modelPost} from "@/pages/[adminPath]/ajax/pi/[sessionId]/model";
import type {PiDb} from "@/server/pi/types";

/**
 * continue / model 两个新端点的运行时守卫测试（第三轮评审补）。
 *
 * 端点在守卫通过后才碰 DO stub，所以 403/404/409 三条分支不需要真 DO；
 * DO 内部行为（continueRun / setModel）由 PiAssistant 的 DO 测试覆盖。
 */

const db = env.FEED_DB as unknown as PiDb;
const OWNER = "pi-route-owner";
const ORIGIN = "https://feed.example.com";

const ALLOWED_LOCALS = {
  authUser: {id: OWNER, role: null},
  rbacBanned: false,
  rbacDeviceRevoked: false,
  rbacMustChangePassword: false,
  rbacPermissions: new Set(["*"]),
};

const DENIED_LOCALS = {
  ...ALLOWED_LOCALS,
  rbacPermissions: new Set(["content:other:read"]),
};

function post(
  handler: typeof continuePost,
  locals: Record<string, unknown>,
  sessionId: string,
): Promise<Response> {
  const request = new Request(`${ORIGIN}/admin/ajax/pi/${sessionId}/x`, {method: "POST"});
  return handler({
    locals,
    params: {adminPath: "admin", sessionId},
    request,
    url: new URL(request.url),
  } as unknown as APIContext) as Promise<Response>;
}

function getModels(locals: Record<string, unknown>): Promise<Response> {
  const request = new Request(`${ORIGIN}/admin/ajax/pi/models`, {method: "GET"});
  return modelsGet({
    locals,
    params: {adminPath: "admin"},
    request,
    url: new URL(request.url),
  } as unknown as APIContext) as Promise<Response>;
}

afterEach(async () => {
  await db.prepare("DELETE FROM pi_session WHERE owner_user_id = ?").bind(OWNER).run();
});

describe("pi session route guards over the real D1", () => {
  it("rbac 无权限 → 403（continue 与 model 同守卫）", async () => {
    const a = await post(continuePost, DENIED_LOCALS, "nope1234567");
    expect(a.status).toBe(403);
    const b = await post(modelPost, DENIED_LOCALS, "nope1234567");
    expect(b.status).toBe(403);
  });

  it("会话不存在 → 404，走 serviceError 本地化返回", async () => {
    const a = await post(continuePost, ALLOWED_LOCALS, "nope1234567");
    expect(a.status).toBe(404);
    expect(await a.json()).toHaveProperty("error");

    const b = await post(modelPost, ALLOWED_LOCALS, "nope1234567");
    expect(b.status).toBe(404);
  });

  it("模型下拉端点：无权限 403；有权限 200 且含默认模型", async () => {
    expect((await getModels(DENIED_LOCALS)).status).toBe(403);
    const ok = await getModels(ALLOWED_LOCALS);
    expect(ok.status).toBe(200);
    const data = (await ok.json()) as {
      entries: {provider: string; id: string; isDefault: boolean}[];
    };
    expect(data.entries.some((entry) => entry.isDefault)).toBe(true);
  });
});
