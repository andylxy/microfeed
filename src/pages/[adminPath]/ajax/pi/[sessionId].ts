import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {
  deletePiSessionHandler,
  getPiSessionHandler,
  updatePiSessionHandler,
} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 单会话读（GET）/ 改名（PUT）/ 软删（DELETE）。 */
export const GET: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_READ, request, env.FEED_DB,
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
    const response = serviceError(error);
    if (response) return response;
    throw error;
  }
};

export const PUT: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_MANAGE, request, env.FEED_DB,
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
    const response = serviceError(error);
    if (response) return response;
    throw error;
  }
};

export const DELETE: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const result = await deletePiSessionHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      params.sessionId ?? "",
    );
    return jsonResponse(result);
  } catch (error) {
    const response = serviceError(error);
    if (response) return response;
    throw error;
  }
};
