import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {listPiActionLogsHandler} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 审计流水（GET，ADR-0095）：管理员全量视图，keyset 分页 + 六维筛选，默认按 written_at DESC。
 *
 * 不再按当前登录账号过滤——`content:pi-audit:read` 只授超管，全量读不越过既有闸门。
 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AUDIT_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  const url = new URL(request.url);
  const param = (key: string) => url.searchParams.get(key) ?? undefined;
  try {
    const entries = await listPiActionLogsHandler(
      env.FEED_DB as unknown as PiDb,
      {
        flag: param("flag"),
        source: param("source"),
        tool: param("tool"),
        targetTable: param("targetTable"),
        ownerUserId: param("ownerUserId"),
        from: param("from"),
        to: param("to"),
        keyword: param("keyword"),
        cursorWrittenAt: param("cursorWrittenAt"),
        cursorId: param("cursorId"),
        limit: param("limit"),
      },
    );
    return jsonResponse(entries, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
