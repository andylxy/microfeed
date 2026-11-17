import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {
  clearDeleting,
  getPiSession,
} from "@/server/pi/store";
import {PI_ERRORS} from "@/server/pi/errors";
import {
  markPiSessionDeletingHandler,
  purgePiSessionHandler,
} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {AppError} from "@/shared/errors";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 物删两步：先 destroyStorage()（DO 侧 abort + deleteAll），再 D1 DELETE。
 * 在途栅栏：先 markDeleting=1，state/prompt 读到 1 一律 409；
 * deleteAll 失败 → 清栅栏、返回 5xx 且不删 D1 行（可重试）。
 */
export const DELETE: APIRoute = async ({locals, params, request}) => {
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
    await markPiSessionDeletingHandler(db, owner, id);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    await stub.destroyStorage(owner);
    const result = await purgePiSessionHandler(db, owner, id);
    return jsonResponse(result);
  } catch (error) {
    await clearDeleting(db, owner, id).catch(() => undefined);
    const response = serviceError(error);
    if (response) return response;
    throw error;
  }
};
