import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {
  createPiSessionHandler,
  listPiSessionsHandler,
} from "@/server/pi/handlers";
import {resolvePiModelId} from "@/server/pi/model";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** Pi 会话列表（GET）/ 新建（POST）。ADR-0078：读走 content:pi-chat:read、写走 manage。 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const entries = await listPiSessionsHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
    );
    return jsonResponse(entries, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

export const POST: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const session = await createPiSessionHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      body,
      resolvePiModelId(env),
    );
    return jsonResponse(session, {status: 201});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
