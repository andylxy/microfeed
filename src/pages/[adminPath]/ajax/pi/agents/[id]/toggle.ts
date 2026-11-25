import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import {toggleAgentPresetHandler} from "@/server/pi/agent-preset-handlers";
import type {PiDb} from "@/server/pi/types";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** Agent 预设启停，ADR-0096。停用不校验其它字段，坏配置的行也必须停得掉。 */
export const POST: APIRoute = async ({locals, request, params}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_AGENTS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const preset = await toggleAgentPresetHandler(
      env.FEED_DB as unknown as PiDb, params.id ?? "", body,
    );
    return jsonResponse(preset);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
