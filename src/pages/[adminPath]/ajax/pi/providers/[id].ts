import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {
  deletePiAiProviderHandler,
  updatePiAiProviderHandler,
} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 单个 AI 提供商改（PUT）/ 物理删（DELETE）。
 *
 * 物理删除连带该行密文一起消失（ADR-0080 / ADR-0082）：密钥加密存本表，
 * 删行即删密文，没有残留的部署侧 Secret 需要清理。
 */
export const PUT: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_PROVIDERS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const provider = await updatePiAiProviderHandler(
      env.FEED_DB as unknown as PiDb,
      params.id ?? "",
      body,
      env,
    );
    return jsonResponse(provider);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

export const DELETE: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_PROVIDERS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const result = await deletePiAiProviderHandler(
      env.FEED_DB as unknown as PiDb,
      params.id ?? "",
    );
    return jsonResponse(result);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
