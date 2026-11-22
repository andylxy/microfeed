import {env} from "cloudflare:workers";
import type {APIRoute} from "astro";

import {jsonResponse, serviceError} from "@/server/http";
import {loadPiNoteTags, savePiNoteTags} from "@/server/pi/note-tags";
import {requireRbac} from "@/server/rbac/guard";
import {PERMISSION_CODES} from "@/shared/Constants";
import {piNoteTagDictionaryInputSchema} from "@/shared/Pi";

/**
 * Pi 笔记标签字典（ADR-0086）：GET 读 / PUT 整份覆盖写。
 *
 * 字典全站单份、跨用户共享，存 `settings` 表，守卫与设置页对齐（读写都用
 * `content:settings:manage`，即设置页自身的守卫码）——能进设置页才能看/改
 * 全局字典，不加新权限码、零迁移。笔记「打标」走 notes 端点的 `tags` 字段
 * （notes manage）；无 settings manage 的 Pi 用户读字典得空列表、打标时
 * 看不到候选，但 own 笔记上已贴的标签 id 仍随 note 正常读写。
 */
export const GET: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_SETTINGS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  try {
    const tags = await loadPiNoteTags(env.FEED_DB);
    return jsonResponse({entries: tags}, {headers: {"cache-control": "private, no-store"}});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};

export const PUT: APIRoute = async ({locals, request}) => {
  const guard = await requireRbac(
    locals, PERMISSION_CODES.CONTENT_SETTINGS_MANAGE, request, env.FEED_DB,
  );
  if (guard) return guard;
  const body = await request.json().catch(() => null);
  const parsed = piNoteTagDictionaryInputSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({error: "invalid_input"}, {status: 400});
  }
  try {
    await savePiNoteTags(env.FEED_DB, parsed.data.tags);
    return jsonResponse({entries: parsed.data.tags});
  } catch (error) {
    const response = serviceError(error, request);
    if (response) return response;
    throw error;
  }
};
