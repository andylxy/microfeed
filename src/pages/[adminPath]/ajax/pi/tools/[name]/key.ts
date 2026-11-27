import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import {setPiToolKeyHandler} from "@/server/pi/agent-preset-handlers";
import type {PiDb} from "@/server/pi/types";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * Pi 工具密钥写入（POST，ADR-0102）：body `{apiKey}` 明文，handler 收到即加密入库，
 * 库只留密文 + 末四位 hint，明文不落库/日志/响应。响应回 `{ok, hint}`——hint 的形由
 * 服务端 `providerKeyHint` 决定，前端拿它就地更新回显、不另算一遍。
 * 下一次 `installPiTools` 装配门控生效。
 *
 * 路径参数 `name` = 工具名；对全部 22 个对话工具开放（结构统一后每个工具都有 key 输入位置），
 * 执行器专用名与陌生名 400。声明清单只标注工具是否消费该配置，不限制写入。
 * 守 `content:pi-agents:manage`（仅超管），与启停同码。
 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AGENTS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const {hint} = await setPiToolKeyHandler(
      env.FEED_DB as unknown as PiDb,
      env,
      params.name ?? "",
      body,
    );
    return jsonResponse({ok: true, hint});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
