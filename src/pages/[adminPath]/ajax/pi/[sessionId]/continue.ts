import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {requireActivePiSession} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 继续空闲会话（POST，方案 §13：maxTurns=12 触发 unanswered + turn_limit 后，
 * UI 提供「继续」入口，200 返回回执）。无新输入，重跑现有 transcript。
 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const id = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  try {
    const session = await requireActivePiSession(db, owner, id);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    const operationId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const receipt = await stub.continueRun(owner, operationId);
    return jsonResponse(receipt, {status: 201});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
