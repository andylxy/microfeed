import {env} from "cloudflare:workers";
import {CLOUDFLARE_PROVIDER_ID} from "agents/models/pi-ai";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {PI_ERRORS} from "@/server/pi/errors";
import {resolvePiModelId} from "@/server/pi/model";
import {resolveModelChoice} from "@/server/pi/providers";
import {requireActivePiSession} from "@/server/pi/handlers";
import {piModelSelectSchema} from "@/shared/Pi";
import {AppError} from "@/shared/errors";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 切换会话模型（POST）。
 *
 * 两种载荷：
 * - `{auto: true}`：切回「自动」——恢复默认模型并清掉偏好标记，下次提交重新选第三方；
 * - `{provider, id}`：用户在下拉里手动选的模型，须是全站可用项。
 *
 * 其余载荷一律 400。setModel 在 DO 内完成并同步 `pi_session.model_id`（方案 §17-A1），
 * 同时置位 `prefModelApplied`，之后提交不再被「自动切第三方」覆盖。
 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const id = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  try {
    const session = await requireActivePiSession(db, owner, id);
    const body = await request.json().catch(() => null);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    const wantsAuto = body !== null && typeof body === "object" &&
      (body as {auto?: unknown}).auto === true;
    if (wantsAuto) {
      await stub.setAutoModel(owner, id);
      return jsonResponse(
        {auto: true, modelId: resolvePiModelId(env), provider: CLOUDFLARE_PROVIDER_ID},
        {status: 200},
      );
    }
    // 既非「自动」也不是合法 `{provider, id}` 选择（含空 body）一律 400：
    // 不再保留「空 body 重置默认模型」的旧分支（对应已删除的「应用当前默认模型」按钮）。
    const parsed = piModelSelectSchema.safeParse(body);
    if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
    const choice = await resolveModelChoice(db, env, parsed.data.provider, parsed.data.id);
    await stub.setModel(owner, id, choice);
    return jsonResponse({modelId: choice.id, provider: choice.provider}, {status: 200});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
