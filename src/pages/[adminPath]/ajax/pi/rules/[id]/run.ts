import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {runPiRuleHandler} from "@/server/pi/handlers";
import {createAgentPromptRunner, createExecutorRunner} from "@/server/pi/providers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 手动触发（POST）：立即执行一次并返回结果，不等 cron。 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_RULES_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const db = env.FEED_DB as unknown as PiDb;
    // runner 必须与 cron 同源注入：只传 agent_prompt 版会让执行器规则「立即执行」直接报
    // `executor runner not wired by the caller`（ADR-0090）。
    const result = await runPiRuleHandler(
      db,
      locals.authUser?.id ?? "",
      params.id ?? "",
      createAgentPromptRunner(db, env),
      createExecutorRunner(db, env),
    );
    return jsonResponse(result, {status: 201});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
