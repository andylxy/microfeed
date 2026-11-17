import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {getPiSession} from "@/server/pi/store";
import {PI_ERRORS} from "@/server/pi/errors";
import {requireRbac} from "@/server/rbac/guard";
import {AppError} from "@/shared/errors";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 继续空闲会话（POST，方案 §13：maxTurns=12 触发 unanswered + turn_limit 后，
 * UI 提供「继续」，200 而非抛错）。无新输入，重跑现有 transcript。
 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const id = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  try {
    const session = await getPiSession(db, owner, id);
    if (!session) throw new AppError(PI_ERRORS.notFound, 404);
    if (session.deleting) throw new AppError(PI_ERRORS.purgeNeedsDelete, 409);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    const operationId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const receipt = await stub.continueRun(owner, operationId);
    return jsonResponse(receipt, {status: 201});
  } catch (error) {
    const response = serviceError(error);
    if (response) return response;
    throw error;
  }
};
