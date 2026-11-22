import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {
  createPiTaskHandler,
  listPiTasksHandler,
} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 任务列表（GET，可按 status 过滤 + keyset 分页）/ 新建（POST）。 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_TASKS_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  const url = new URL(request.url);
  try {
    const entries = await listPiTasksHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      {
        status: url.searchParams.get("status") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
        cursorUpdatedAt: url.searchParams.get("cursorUpdatedAt") ?? undefined,
        cursorId: url.searchParams.get("cursorId") ?? undefined,
      },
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
    locals, PERMISSION_CODES.CONTENT_PI_TASKS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const task = await createPiTaskHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      body,
    );
    return jsonResponse(task, {status: 201});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
