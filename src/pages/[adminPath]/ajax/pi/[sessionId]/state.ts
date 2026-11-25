import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {readAgentIdentity} from "@/server/pi/agent-switch";
import {requireActivePiSession} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PI_ERRORS} from "@/server/pi/errors";
import {AppError} from "@/shared/errors";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 状态轮询（GET）：watch() 单读 + entries 最近窗口 + 元数据 fail-open 守卫。 */
export const GET: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_CHAT_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  const owner = locals.authUser?.id ?? "";
  const id = params.sessionId ?? "";
  const db = env.FEED_DB as unknown as PiDb;
  try {
    const session = await requireActivePiSession(db, owner, id);
    const stub = env.PI_ASSISTANT.getByName(session.doName);
    const [state, entries, agent] = await Promise.all([
      stub.readState(owner, session.modelId),
      // A7：视图窗口 50→100。PiSession.entries 的三参形式硬编码 cursor=undefined
      // （读 .js 实证），向前翻页的 cursor 续传受 API 限制，见方案 §24.4 #15。
      stub.readEntries(owner, 100),
      // ADR-0098：会话当前身份（空 = 内置默认），供对话页下拉回显。
      readAgentIdentity(db, owner, id),
    ]);
    // 快照 fail-open 守卫，两条判据任一命中即 409 transcriptMissing：
    // ① 有提交回执但 transcript 0 条；② DO meta 的 epoch 与 D1 不一致（DO 被重建/回滚到旧快照）。
    if (session.lastOperationId && entries.length === 0) {
      throw new AppError(PI_ERRORS.transcriptMissing, 409);
    }
    if (state.transcriptEpoch !== null && state.transcriptEpoch !== session.transcriptEpoch) {
      throw new AppError(PI_ERRORS.transcriptMissing, 409);
    }
    return jsonResponse(
      {state, entries, agent},
      {headers: {"cache-control": "private, no-store"}},
    );
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
