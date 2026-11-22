import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import type {PiDb} from "@/server/pi/types";
import {
  deletePiNoteHandler,
  getPiNoteHandler,
  overwritePiNoteHandler,
  updatePiNoteHandler,
} from "@/server/pi/handlers";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";

/** 单笔记读（GET）/ 改名或追加（PUT，`mode:"overwrite"` 走整段覆盖）/ 物理删（DELETE）。 */
export const GET: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_NOTES_READ, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const note = await getPiNoteHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      params.id ?? "",
    );
    return jsonResponse(note, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

export const PUT: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_NOTES_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  try {
    const db = env.FEED_DB as unknown as PiDb;
    const owner = locals.authUser?.id ?? "";
    // ADR-0085：mode=overwrite 时整段覆盖（自动保存），否则沿用追加/改名语义。
    const overwrite =
      body !== null && typeof body === "object" &&
      (body as Record<string, unknown>).mode === "overwrite";
    const note = overwrite
      ? await overwritePiNoteHandler(db, owner, params.id ?? "", body)
      : await updatePiNoteHandler(db, owner, params.id ?? "", body);
    return jsonResponse(note);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

export const DELETE: APIRoute = async ({locals, params, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_PI_NOTES_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const result = await deletePiNoteHandler(
      env.FEED_DB as unknown as PiDb,
      locals.authUser?.id ?? "",
      params.id ?? "",
    );
    return jsonResponse(result);
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
