import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {getPiSession} from "@/server/pi/store";
import {PI_ERRORS} from "@/server/pi/errors";
import {
  parsePiPrompt,
  touchPiSessionOperationHandler,
} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {AppError} from "@/shared/errors";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 提交指令（POST）：校验 body → 读会话 doName → DO submitPrompt → 记 last_operation_id。 */
export const POST: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const id = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  const body = await request.json().catch(() => null);
  try {
    const input = parsePiPrompt(body);
    const session = await getPiSession(db, owner, id);
    if (!session) throw new AppError(PI_ERRORS.notFound, 404);
    if (session.deleting) throw new AppError(PI_ERRORS.purgeNeedsDelete, 409);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    // 首次提交时把 D1 的 transcript_epoch 写进 DO meta，作快照丢失的第二判据。
    await stub.initTranscript(owner, session.transcriptEpoch);
    const receipt = await stub.submitPrompt(owner, input.text, input.operationId);
    // DO 提交成功后再记 D1；失败时 last_operation_id 陈旧 1 值，客户端不据它判成功。
    await touchPiSessionOperationHandler(
      db, owner, id, receipt.operationId,
    );
    return jsonResponse(receipt, {status: 201});
  } catch (error) {
    const response = serviceError(error);
    if (response) return response;
    throw error;
  }
};
