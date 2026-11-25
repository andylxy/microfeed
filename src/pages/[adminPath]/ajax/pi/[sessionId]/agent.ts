import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {requireActivePiSession} from "@/server/pi/handlers";
import {requireAgentPreset} from "@/server/pi/agent-preset-handlers";
import {PI_ERRORS} from "@/server/pi/errors";
import type {PiDb} from "@/server/pi/types";
import {requireRbac} from "@/server/rbac/guard";
import {jsonResponse, serviceError} from "@/server/http";
import {PERMISSION_CODES} from "@/shared/Constants";
import {piAgentSelectSchema} from "@/shared/Pi";
import {AppError} from "@/shared/errors";

/**
 * 切换会话 agent（ADR-0096）：ajax 层读预设并校验，DO 层做 SDK 原子替换 + 写会话身份列
 * （ADR-0098）。
 *
 * 权限用 chat:manage——选用 agent 是写会话状态的动作，但普通用户可用
 * （chat:manage 已授普通角色）；agent 预设的**配置**另由 pi-agents:manage 守。
 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const sessionId = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  try {
    const session = await requireActivePiSession(db, owner, sessionId);
    const body = await request.json().catch(() => null);
    const parsed = piAgentSelectSchema.safeParse(body);
    if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
    const preset = await requireAgentPreset(db, parsed.data.presetId);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    await stub.setAgent(owner, sessionId, preset);
    return jsonResponse({presetId: preset.id, presetName: preset.name}, {status: 200});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

/**
 * 回内置默认（ADR-0098 D5）：DO 侧 `instructions` 清空、工具还原全量，身份列写成「无预设」。
 * 会话数据与历史对话一律不动。
 */
export const DELETE: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const sessionId = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  try {
    const session = await requireActivePiSession(db, owner, sessionId);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    await stub.clearAgent(owner, sessionId);
    return jsonResponse({presetId: "", presetName: ""}, {status: 200});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
