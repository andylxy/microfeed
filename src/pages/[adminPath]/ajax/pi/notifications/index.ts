import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {listPiNotificationsHandler} from "@/server/pi/handlers";
import {hasPermission, requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 通知列表 + 未读数（GET）。
 *
 * 查询参数：`limit`（默认 50，上限 200）、`before=<created_at>,<id>` 游标。
 * 复用 `CONTENT_PI_RULES_READ`：通知是规则执行产生的，能看规则就能看自己的通知。
 *
 * 响应带 `canManage`：标记已读 / 删除两个写端点要 `CONTENT_PI_RULES_MANAGE`，
 * 前端据此隐藏「全部已读」与删除按钮 —— 只读账号点了只会拿 403。
 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_RULES_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  const url = new URL(request.url);
  try {
    const page = await listPiNotificationsHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      {
        limit: url.searchParams.get("limit") ?? undefined,
        before: url.searchParams.get("before") ?? undefined,
      },
    );
    return jsonResponse(
      {...page, canManage: hasPermission(locals, PERMISSION_CODES.CONTENT_PI_RULES_MANAGE)},
      {headers: {"cache-control": "private, no-store"}},
    );
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
