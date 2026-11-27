import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import {togglePiToolHandler} from "@/server/pi/agent-preset-handlers";
import type {PiDb} from "@/server/pi/types";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * Pi 工具全局启停切换（PATCH，用户 2026-11-26）：写 `pi_tool_registry` 启停位，下一次
 * `installPiTools` 装配即生效（新建 DO 实例），免部署。
 *
 * 路径参数 `name` = 工具名；body 只带 `{enabled}`。守 `content:pi-agents:manage`（仅超管）。
 * `timeNow` 拒禁、未知名 / 执行器专用名一律 400——这些业务规则都在 handler 层
 * （`togglePiToolHandler`），本端点只做鉴权与转发。
 */
export const PATCH: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AGENTS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    await togglePiToolHandler(
      env.FEED_DB as unknown as PiDb,
      params.name ?? "",
      body,
    );
    return jsonResponse({ok: true});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
