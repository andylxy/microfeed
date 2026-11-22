import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {readPiNotificationsHandler} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 标记已读（POST）：body `{id}` 单条 / `{all:true}` 全部；只动当前账号的行。
 *
 * 写操作要 `CONTENT_PI_RULES_MANAGE`，与 `ajax/pi/rules` 的写/删同码 ——
 * 只读账号能看通知列表，但不能改状态（读权限只放行 GET）。
 */
export const POST: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_RULES_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const result = await readPiNotificationsHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      body,
    );
    return jsonResponse(result);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
