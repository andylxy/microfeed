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
 * AI 提供商列表（GET）/ 新建（POST，D7）。
 *
 * 写端点只接 `apiKeyRef`（Secret 名）：`apiKey` / `secret` 这类字段会被
 * schema 的 strict 校验直接拒掉，密钥永远不进 D1。
 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const entries = await listPiAiProvidersHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
    );
    return jsonResponse(entries, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error);
    if (response) return response;
    throw error;
  }
};

export const POST: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_MANAGE, request, env.FEED_DB,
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
    const response = serviceError(error);
    if (response) return response;
    throw error;
  }
};
