import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {listPiModelOptionsHandler} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 对话页模型下拉数据源（GET）：Workers AI 默认 + 启用的第三方（全站共享）。
 *
 * 只读。用对话的读权限而非 provider 管理权限：能打开对话就能选模型，不必额外
 * 授予配置数据源的权限。
 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const entries = await listPiModelOptionsHandler(
      env.FEED_DB as unknown as PiDb,
      env,
    );
    return jsonResponse(entries, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
