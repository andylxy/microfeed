import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {getPiUsageHandler} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 用量（GET）：今日 + 近 7 天（UTC 日界）。当日无记录 → 404 usageMissing，前端按 0 展示。 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_USAGE_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const usage = await getPiUsageHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
    );
    return jsonResponse(usage, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
