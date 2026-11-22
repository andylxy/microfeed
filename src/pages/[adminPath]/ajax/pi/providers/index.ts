import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {
  createPiAiProviderHandler,
  listPiAiProvidersHandler,
} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * AI 提供商列表（GET）/ 新建（POST，D7 / ADR-0082）。
 *
 * 写端点接 `apiKey` 明文（服务端立即加密入库、只回显 hint）；`secret` /
 * `key` 这类拼错字段仍被 strict 校验拒掉。本层只做 RBAC + 转调，不含加解密。
 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_PROVIDERS_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const entries = await listPiAiProvidersHandler(
      env.FEED_DB as unknown as PiDb,
    );
    return jsonResponse(entries, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

export const POST: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_PROVIDERS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const provider = await createPiAiProviderHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      body,
      env,
    );
    return jsonResponse(provider, {status: 201});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
