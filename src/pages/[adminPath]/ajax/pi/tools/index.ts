import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import {listPiToolsHandler} from "@/server/pi/agent-preset-handlers";
import type {PiDb} from "@/server/pi/types";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * Pi 工具管理页列表（GET，用户 2026-11-26 全局启停）：返回 21 个对话工具的
 * name + description + 启停位。
 *
 * 守 `content:pi-agents:read`（仅超管），与写同码——工具与 agent 预设/底座同属配置域，
 * 授权边界一致（ADR-0097），复用 agents 码不新增权限码。
 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AGENTS_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const result = await listPiToolsHandler(env.FEED_DB as unknown as PiDb);
    return jsonResponse(result, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
