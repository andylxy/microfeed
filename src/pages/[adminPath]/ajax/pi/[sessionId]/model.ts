import {env} from "cloudflare:workers";
import {CLOUDFLARE_PROVIDER_ID} from "agents/models/pi-ai";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {resolvePiModelId} from "@/server/pi/model";
import {requireActivePiSession} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 把部署当前的默认模型（`vars.PI_MODEL_ID`，Workers AI）应用到会话（POST，
 * 方案 §17-A1：setModel 成功后同步 `pi_session.model_id`，DO 内完成）。
 *
 * Pi 1.5 的 `defaults` 只对新建会话生效，改配置对已有会话生效 0 次，
 * 这个端点是已有会话跟上新默认模型的唯一入口。
 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const id = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  try {
    const session = await requireActivePiSession(db, owner, id);
    const modelId = resolvePiModelId(env);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    await stub.setModel(owner, id, {provider: CLOUDFLARE_PROVIDER_ID, id: modelId});
    return jsonResponse({modelId}, {status: 200});
  } catch (error) {
    const response = serviceError(error);
    if (response) return response;
    throw error;
  }
};
