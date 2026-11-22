import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {completePiTaskHandler} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 完成任务（POST）：幂等，completed_at 不被覆盖。 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_TASKS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const task = await completePiTaskHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      params.id ?? "",
    );
    return jsonResponse(task);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
