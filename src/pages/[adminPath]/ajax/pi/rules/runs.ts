import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {listPiRuleRunsHandler} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 规则执行记录（GET，可选 ruleId 过滤；保留最近 500 条）。 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_RULES_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  const url = new URL(request.url);
  try {
    const entries = await listPiRuleRunsHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      {
        ruleId: url.searchParams.get("ruleId") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
      },
    );
    return jsonResponse(entries, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error);
    if (response) return response;
    throw error;
  }
};
