import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {applyDefaultAgentIfNeeded} from "@/server/pi/agent-preset-handlers";
import {
  parsePiPrompt,
  requireActivePiSession,
  touchPiSessionOperationHandler,
} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 提交指令（POST）：校验 body → 读会话 doName → DO submitPrompt → 记 last_operation_id。 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const id = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  const body = await request.json().catch(() => null);
  try {
    const input = parsePiPrompt(body);
    const session = await requireActivePiSession(db, owner, id);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    // 首次提交时把 D1 的 transcript_epoch 写进 DO meta，作快照丢失的第二判据。
    await stub.initTranscript(owner, session.transcriptEpoch);
    // ADR-0098 D4：新会话首条消息前套全局默认 agent（切过身份的会话在函数内被跳过）。
    if (!session.lastOperationId) {
      await applyDefaultAgentIfNeeded(db, owner, id, stub);
    }
    const receipt = await stub.submitPrompt(owner, input.text, input.operationId, session.modelId);
    // DO 提交成功后再记 D1；失败时 last_operation_id 陈旧 1 值，客户端不据它判成功。
    await touchPiSessionOperationHandler(
      db, owner, id, receipt.operationId,
    );
    return jsonResponse(receipt, {status: 201});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
