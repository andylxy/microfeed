import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {listPiActionLogsHandler} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 自动写流水（GET）：keyset 分页 + flag/source 筛选，默认按 written_at DESC。 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AUDIT_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  const url = new URL(request.url);
  try {
    const entries = await listPiActionLogsHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      {
        flag: url.searchParams.get("flag") ?? undefined,
        source: url.searchParams.get("source") ?? undefined,
        cursorWrittenAt: url.searchParams.get("cursorWrittenAt") ?? undefined,
        cursorId: url.searchParams.get("cursorId") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
      },
    );
    return jsonResponse(entries, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
