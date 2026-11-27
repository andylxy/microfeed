import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import {
  getBasePersonaHandler,
  updateBasePersonaHandler,
} from "@/server/pi/agent-preset-handlers";
import type {PiDb} from "@/server/pi/types";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 共享底座人设读（GET，拆页新增）：返回 `{basePrompt}`（库值或回落常量）。
 *
 * 底座管理自成 `pi/base-persona` 页，不再借 `GET /ajax/pi/agents` 的 `basePrompt`
 * 字段顺带取，故单开这一只读端点。守 `content:pi-agents:read`（仅超管），与写同码。
 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AGENTS_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const result = await getBasePersonaHandler(env.FEED_DB as unknown as PiDb);
    return jsonResponse(result, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

/**
 * 共享底座人设更新（PATCH，ADR-0100）：UPSERT 单行 `pi_agent_base_persona`。
 *
 * 底座叠加给全站所有 agent，属写配置，按 `content:pi-agents:manage` 守卫（仅超管）。
 */
export const PATCH: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AGENTS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    await updateBasePersonaHandler(env.FEED_DB as unknown as PiDb, body);
    return jsonResponse({ok: true});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
