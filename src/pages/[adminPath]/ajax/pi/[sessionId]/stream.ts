import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {serviceError} from "@/server/http";
import {piDebug} from "@/server/debug";
import type {PiDb} from "@/server/pi/types";
import {requireActivePiSession} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * Pi 对话流式端点（ADR-0083，GET）：订阅 DO 的 session.watch() pi.live partial，
 * 以 text/event-stream 把生成中的思考/正文全量快照逐条推给前端。
 *
 * DO RPC 支持按引用传 RpcTarget（ReadableStreamDefaultController 是 RpcTarget）：
 * 这里把 ReadableStream 的 controller 交给 stub.streamState，DO 在 watch listener 里
 * enqueue SSE 帧，本响应体即同一 ReadableStream。run 结束 DO 发 done 终态并关流；
 * 前端断开（切会话/卸载）触发 cancel，controller.abort 让 DO 侧 enqueue 抛错收尾。
 * 复用 CONTENT_PI_CHAT_READ（与 state.ts 同码），不加新权限码。
 */
export const GET: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const id = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  let session: Awaited<ReturnType<typeof requireActivePiSession>>;
  try {
    session = await requireActivePiSession(db, owner, id);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
  const stub = env.PI_ASSISTANT.getByName(session.doName);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // streamState 在 DO 侧订阅 watch 并 enqueue，run 结束自行 close；此处不 await，
      // 让响应体立刻以 SSE 头返回、后续帧随 watch 推送。DO 内部吞掉 enqueue/close 异常，
      // 前端断开由 cancel 兜底。
      void stub.streamState(owner, controller);
    },
    cancel() {
      // 前端 EventSource 断开：让 DO 收尾活跃流（关 watch + close controller）。
      // streamAbort 内部已吞可预期异常（watch 已关/controller 已 close/无活跃流），
      // 走到这里的 rejection 属意外，用 piDebug 记录（生产静默、dev 可见）而非静默吞，
      // 既防 unhandled rejection 又不掩盖真问题。
      void stub.streamAbort(owner).catch((error) => {
        piDebug(env, "piStream.cancel.abortFailed", {session: id, error: String(error)});
      });
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "private, no-store",
      connection: "keep-alive",
    },
  });
};
