import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import {listAgentOptionsHandler} from "@/server/pi/agent-preset-handlers";
import type {PiDb} from "@/server/pi/types";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * 对话页 agent 下拉（ADR-0097）。守 `content:pi-chat:read`——编辑角色已有该码。
 *
 * 为什么不复用 `/ajax/pi/agents`：那个端点返全量预设（含人设 instructions 与
 * 工具清单），由 `content:pi-agents:read` 守；为了一个下拉把那个码下发给编辑角色，
 * 会连带把全站 agent 的人设文本与 22 个工具名一起开放。本端点只返三字段。
 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const options = await listAgentOptionsHandler(env.FEED_DB as unknown as PiDb);
    return jsonResponse(options, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
