import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import {setPiToolHeadersHandler} from "@/server/pi/agent-preset-handlers";
import type {PiDb} from "@/server/pi/types";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * Pi 工具自定义请求头写入（POST，ADR-0103）：body `{headers?: {名字: 值}, remove?: [名字]}`，
 * handler 收到即逐值 AES-GCM 加密入库，库只留密文 + 名字，值明文不落库/日志/响应。
 * **合并写**：没提交的名字原样保留，删除走 `remove`（值不回显，整组覆盖会静默删掉原有头）。
 * 响应回 `{ok, headersNames}`，前端拿它就地更新「已配置请求头」回显。
 * 下一次 `installPiTools` 装配门控生效（缺失/坏密文会被跳过）。
 *
 * 路径参数 `name` = 工具名；对全部 22 个对话工具开放（结构统一），执行器专用名与陌生名
 * 400。声明清单只标注工具是否消费该配置与强度，不限制写入。
 * 守 `content:pi-agents:manage`（仅超管），与启停同码。
 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AGENTS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const {headersNames} = await setPiToolHeadersHandler(
      env.FEED_DB as unknown as PiDb,
      env,
      params.name ?? "",
      body,
    );
    return jsonResponse({ok: true, headersNames});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
