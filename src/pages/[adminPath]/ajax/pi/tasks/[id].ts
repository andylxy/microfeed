import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {
  deletePiTaskHandler,
  getPiTaskHandler,
  updatePiTaskHandler,
} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 单任务读（GET）/ 改（PUT）/ 物理删（DELETE）。 */
export const GET: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_TASKS_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const task = await getPiTaskHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      params.id ?? "",
    );
    return jsonResponse(task, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

export const PUT: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_TASKS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const task = await updatePiTaskHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      params.id ?? "",
      body,
    );
    return jsonResponse(task);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

export const DELETE: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_TASKS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const result = await deletePiTaskHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      params.id ?? "",
    );
    return jsonResponse(result);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
