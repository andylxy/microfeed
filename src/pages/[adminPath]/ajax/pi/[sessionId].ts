import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {
  deletePiSessionHandler,
  getPiSessionHandler,
  updatePiSessionHandler,
} from "@/server/pi/handlers";
import {getPiSession} from "@/server/pi/store";
import {PI_ERRORS} from "@/server/pi/errors";
import {requireRbac} from "@/server/rbac/guard";
import {AppError} from "@/shared/errors";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 单会话读（GET）/ 改名（PUT）/ 物理删（DELETE，含 DO destroyStorage + D1 删行）。 */
export const GET: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const session = await getPiSessionHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      params.sessionId ?? "",
    );
    return jsonResponse(session, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

export const PUT: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const session = await updatePiSessionHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      params.sessionId ?? "",
      body,
    );
    return jsonResponse(session);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

export const DELETE: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const id = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  try {
    // 物理删除（ADR-0080）：先清 DO 存储（transcript/inbox/tasks），再删 D1 行。
    const session = await getPiSession(db, owner, id);
    if (!session) throw new AppError(PI_ERRORS.notFound, 404);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    await stub.destroyStorage(owner);
    const result = await deletePiSessionHandler(db, owner, id);
    return jsonResponse(result);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
