import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import {setPiToolUrlHandler} from "@/server/pi/agent-preset-handlers";
import type {PiDb} from "@/server/pi/types";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * Pi 工具外置 url 写入（POST，ADR-0103）：body `{url}` 明文，handler 收到即校验 https
 * 入库（明文列）。下一次 `installPiTools` 装配门控生效（非空但非 https 会被跳过）。
 *
 * 路径参数 `name` = 工具名；对全部 22 个对话工具开放（结构统一），执行器专用名与陌生名
 * 400。声明清单只标注工具是否消费该配置，不限制写入。
 * 守 `content:pi-agents:manage`（仅超管），与启停同码。
 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AGENTS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    await setPiToolUrlHandler(
      env.FEED_DB as unknown as PiDb,
      params.name ?? "",
      body,
    );
    return jsonResponse({ok: true});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
