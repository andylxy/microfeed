import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import {setDefaultAgentPresetHandler} from "@/server/pi/agent-preset-handlers";
import type {PiDb} from "@/server/pi/types";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 把某条 preset 设为全局默认（ADR-0098 D2）。
 *
 * 默认决定「新建会话首条消息前用哪个 agent」，属于全站配置，与 CRUD 同一枚
 * `content:pi-agents:manage`。停用行与不存在行都由 handler 拒（400 / 404）。
 */
export const POST: APIRoute = async ({locals, request, params}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AGENTS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const preset = await setDefaultAgentPresetHandler(
      env.FEED_DB as unknown as PiDb, params.id ?? "",
    );
    return jsonResponse(preset);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
