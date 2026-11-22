import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {rollbackPiActionHandler} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 按审计日志 id 回滚一次自动写（POST）：目标行已被改过 → 409，不覆盖后续修改。 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AUDIT_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const result = await rollbackPiActionHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      params.id ?? "",
    );
    return jsonResponse(result, {status: 201});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
