import {
  adminUrl,
  browserAdminPath,
} from "./AdminPath";
import {API_BASE_PATH} from "./ApiVersion";
import {OAUTH_AUTHORIZATION_SERVER_METADATA_PATH} from "./OAuth";
import type {PermissionAudience} from "./Rbac";

export function randomHex(size: any = 32) {
  const bytes = new Uint8Array(Math.ceil(size / 2));
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte: any) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, size);
}

export function isValidUrl(url: any) {
  let theUrl;
  try {
    theUrl = new URL(url);
  } catch (_) {
    return false;
  }

  return theUrl.protocol === 'http:' || theUrl.protocol === 'https:';
}

export function isLocalDevelopmentHostname(hostname: string) {
  return hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]';
}

export function normalizePublicBucketUrl(value: unknown) {
  const url = String(value ?? '').trim();
  return url === '/media' || url === '/media/' ? '/media/' : url;
}

export function isValidPublicBucketUrl(value: unknown) {
  const url = normalizePublicBucketUrl(value);
  return url === '/media/' || isValidUrl(url);
}

export function normalizeR2CustomDomainUrl(value: unknown): string {
  const input = String(value ?? '').trim();
  if (!input || input.startsWith('/') || /\s/u.test(input)) {
    return '';
  }

  let url: URL;
  try {
    url = new URL(/^https?:\/\//iu.test(input) ? input : `https://${input}`);
  } catch (_) {
    return '';
  }

  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.hostname === 'r2.dev' ||
    url.hostname.endsWith('.r2.dev') ||
    url.hostname === 'workers.dev' ||
    url.hostname.endsWith('.workers.dev')
  ) {
    return '';
  }

  return `${url.origin}/`;
}

export function isR2CustomDomainUrl(value: unknown): boolean {
  return Boolean(normalizeR2CustomDomainUrl(value));
}

export function suggestedR2CustomDomainUrl(hostname: string): string {
  if (
    isLocalDevelopmentHostname(hostname) ||
    hostname.endsWith('.workers.dev')
  ) {
    return 'https://media.example.com/';
  }

  const customHostname = hostname.replace(/^www\./iu, '');
  return `https://media.${customHostname}/`;
}

export function resolvePublicBucketUrl(
  value: unknown,
  hostname: string,
) {
  if (isLocalDevelopmentHostname(hostname)) {
    return '/media/';
  }
  return normalizePublicBucketUrl(value) || '/media/';
}

export function hasFileExtension(pathname: string) {
  const pathnameWithoutTrailingSlash = pathname.replace(/\/+$/u, '');
  return /\/[^/]+\.\w+$/u.test(pathnameWithoutTrailingSlash);
}

export function canonicalPathname(pathname: string) {
  if (pathname === '/') {
    return pathname;
  }
  const pathnameWithoutTrailingSlash = pathname.replace(/\/+$/u, '');
  if (
    pathnameWithoutTrailingSlash === OAUTH_AUTHORIZATION_SERVER_METADATA_PATH
  ) {
    return pathnameWithoutTrailingSlash;
  }
  return hasFileExtension(pathnameWithoutTrailingSlash)
    ? pathnameWithoutTrailingSlash
    : `${pathnameWithoutTrailingSlash}/`;
}

export function randomShortUUID(length: any = 11) {
  const asciiLowercase = 'abcdefghijklmnopqrstuvwxyz';
  const asciiUppercase = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const digits = '0123456789';
  const allChars = asciiLowercase + asciiUppercase + digits + '_-';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += allChars.charAt(Math.floor(Math.random() * allChars.length));
  }
  return result;
}

/** 数字补零到两位：`7` → `"07"`。拼 `HH:MM` / `YYYY-MM-DD` 时用。 */
export function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function secondsToHHMMSS(secs: any) {
  if (!secs) {
    return '00:00:00';
  }
  const secNum = parseInt(secs, 10)
  const hours = Math.floor(secNum / 3600)
  const minutes = Math.floor(secNum / 60) % 60
  const seconds = secNum % 60

  return [hours, minutes, seconds]
    .map((v: any) => v < 10 ? '0' + v : v)
    .join(":")
}

export function humanFileSize(size: any) {
    const i = size === 0 ? 0 : Math.floor(Math.log(size) / Math.log(1024));
    return Number((size / Math.pow(1024, i)).toFixed(2)) + ' ' +
      ['B', 'kB', 'MB', 'GB', 'TB'][i];
}

function normalize (strArray: any) {
  const resultArray = [];
  if (strArray.length === 0) { return ''; }

  if (typeof strArray[0] !== 'string') {
    throw new TypeError('Url must be a string. Received ' + strArray[0]);
  }

  // If the first part is a plain protocol, we combine it with the next part.
  if (strArray[0].match(/^[^/:]+:\/*$/) && strArray.length > 1) {
    strArray[0] = strArray.shift() + strArray[0];
  }

  // There must be two or three slashes in the file protocol, two slashes in anything else.
  if (strArray[0].match(/^file:\/\/\//)) {
    strArray[0] = strArray[0].replace(/^([^/:]+):\/*/, '$1:///');
  } else {
    strArray[0] = strArray[0].replace(/^([^/:]+):\/*/, '$1://');
  }

  for (let i = 0; i < strArray.length; i++) {
    let component = strArray[i];

    if (typeof component !== 'string') {
      throw new TypeError('Url must be a string. Received ' + component);
    }

    if (component === '') { continue; }

    if (i > 0) {
      // Removing the starting slashes for each component but the first.
      component = component.replace(/^[\/]+/, '');
    }
    if (i < strArray.length - 1) {
      // Removing the ending slashes for each component but the last.
      component = component.replace(/[\/]+$/, '');
    } else {
      // For the last component we will combine multiple slashes to a single one.
      component = component.replace(/[\/]+$/, '/');
    }

    resultArray.push(component);

  }

  let str = resultArray.join('/');
  // Each input component is now separated by a single slash except the possible first plain protocol part.

  // remove trailing slash before parameters or hash
  str = str.replace(/\/(\?|&|#[^!])/g, '$1');

  // replace ? in parameters with &
  const parts = str.split('?');
  str = parts.shift() + (parts.length > 0 ? '?': '') + parts.join('&');

  return str;
}

export function removeHostFromUrl(url: any) {
  try {
    const urlObj = new URL(url);
    const path = urlObj.pathname + urlObj.search + urlObj.hash;
    return path.replace(/^\/+/g, '')
  } catch (e) {
    return url;
  }
}

export function mediaReferenceForStorage(
  value: string,
  configuredPublicBucketUrl?: unknown,
  requestUrl?: string,
): string {
  if (!requestUrl) return removeHostFromUrl(value);
  let mediaUrl: URL;
  let publicBucketUrl: URL;
  try {
    const request = new URL(requestUrl);
    mediaUrl = new URL(value, request);
    publicBucketUrl = new URL(
      resolvePublicBucketUrl(
        configuredPublicBucketUrl,
        request.hostname,
      ),
      request,
    );
  } catch {
    return value;
  }
  const bucketPath = publicBucketUrl.pathname.endsWith("/")
    ? publicBucketUrl.pathname
    : `${publicBucketUrl.pathname}/`;
  if (
    mediaUrl.origin === publicBucketUrl.origin &&
    mediaUrl.pathname.startsWith(bucketPath)
  ) {
    return `${mediaUrl.pathname.slice(bucketPath.length)}${mediaUrl.search}${mediaUrl.hash}`;
  }
  return value;
}

export function urlJoin(...args: any) {
  const parts = Array.from(Array.isArray(args[0]) ? args[0] : args);
  return normalize(parts);
}

/**
 * Path could be:
 * 1) Relative url to website, e.g., /assets/default/something.png, or
 * 2) Relative url to R2, e.g., production/something.png
 */
export function urlJoinWithRelative(baseUrl: any, path: any, baseUrlForRelativePath: any = '/') {
  if (!path) {
    return null;
  }

  if (/^https?:\/\//iu.test(path)) {
    return path;
  }

  if (path.startsWith('/')) {
    return urlJoin(baseUrlForRelativePath, path);
  }
  if (baseUrl) {
    return urlJoin(baseUrl, path);
  }
  return urlJoin('/', path);
}

export function buildAudioUrlWithTracking(audioUrl: any, trackingUrls: any, protocal: any='https') {
  if (!audioUrl) {
    return '';
  }
  if (!trackingUrls || trackingUrls.length === 0) {
    return audioUrl;
  }

  try {
    const protocalRegex = /^https?:\/\//;
    const audioUrlNoProtocal = audioUrl.replace(protocalRegex, '');
    const trackingUrlsNoProtocal = trackingUrls.map((u: any) => u.replace(protocalRegex, ''));
    const finalUrl = `${protocal}://${trackingUrlsNoProtocal[0]}`;
    trackingUrlsNoProtocal.shift();
    return urlJoin(finalUrl, ...trackingUrlsNoProtocal, audioUrlNoProtocal);
    // trackingUrlsNoProtocal.forEach((u) => {
    //   const obj = new URL(u, finalUrl);
    //   finalUrl = obj.href;
    // });
    // const finalUrlObj = new URL(audioUrlNoProtocal, finalUrl);
    // return finalUrlObj.href;
  } catch(e) {
    return audioUrl;
  }
}

export function getIdFromSlug(slug: any) {
  let itemId
  let re = /^.*-([\d\w\-_]{11})$/;
  let ok = re.exec(slug);
  if (ok) {
    itemId = ok[1];
  } else {
    re = /^([\d\w\-_]{11})$/;
    ok = re.exec(slug);
    if (ok) {
      itemId = ok[1];
    }
  }
  return itemId;
}

export function escapeHtml(htmlStr: any) {
  return htmlStr.replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function unescapeHtml(htmlStr: any) {
  const namedEntities: Record<string, string> = {
    amp: "&",
    apos: "'",
    copy: "©",
    gt: ">",
    hellip: "…",
    laquo: "«",
    ldquo: "“",
    lsquo: "‘",
    lt: "<",
    mdash: "—",
    nbsp: "\u00a0",
    ndash: "–",
    quot: "\"",
    raquo: "»",
    rdquo: "”",
    reg: "®",
    rsquo: "’",
    trade: "™",
  };
  return String(htmlStr ?? "").replace(
    /&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/giu,
    (entity, decimal, hexadecimal, named) => {
      const codePoint = (value: number) =>
        value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
          ? String.fromCodePoint(value)
          : entity;
      if (decimal) {
        const value = Number.parseInt(decimal, 10);
        return codePoint(value);
      }
      if (hexadecimal) {
        const value = Number.parseInt(hexadecimal, 16);
        return codePoint(value);
      }
      return namedEntities[String(named).toLowerCase()] ?? entity;
    },
  );
}

export function htmlToPlainText(htmlStr: any, _options: any = null) {
  const text = String(htmlStr ?? "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6])\b[^>]*>/giu, "\n")
    .replace(/<[^>]+>/gu, " ");
  return unescapeHtml(text)
    .replace(/[^\S\n]+/gu, " ")
    .replace(/ *\n */gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function truncateString(str: any, num: any, ellipsis: any = true) {
  if (str.length > num) {
    return `${str.slice(0, num)}${ellipsis ? '...' : ''}`;
  } else {
    return str;
  }
}

export function htmlMetaDescription(str: any, isHtml: any = true) {
  const text = isHtml ? htmlToPlainText(str) : str;
  // https://moz.com/learn/seo/meta-description
  return truncateString(text, 155);
}

/**
 * Admin urls
 */
export const ADMIN_URLS = {
  home: (baseUrl: any = '/') =>
    urlJoin(baseUrl, adminUrl("", browserAdminPath())),
  editPrimaryChannel: () =>
    adminUrl("channels/primary", browserAdminPath()),
  /** `query` 是裸查询串（不带 `?`），供那些在链接上自报家门的看板使用，
   *  编辑器据此把返回链接指回去——见 `src/shared/AdminReturnTarget.ts`。 */
  editItem: (itemId: any, query?: string) => {
    const url = adminUrl(`items/${itemId}`, browserAdminPath());
    return query ? `${url}?${query}` : url;
  },
  newItem: (baseUrl: any = '/') =>
    urlJoin(baseUrl, adminUrl("items/new", browserAdminPath())),
  allItems: () => adminUrl("items/list", browserAdminPath()),
  pages: () => adminUrl("pages", browserAdminPath()),
  newPage: () => adminUrl("pages/new", browserAdminPath()),
  editPage: (id: string) => adminUrl(`pages/${id}`, browserAdminPath()),
  siteFiles: () => adminUrl("site-files", browserAdminPath()),
  newSiteFile: () => adminUrl("site-files/new", browserAdminPath()),
  editSiteFile: (id: string) =>
    adminUrl(`site-files/${id}`, browserAdminPath()),
  settings: () => adminUrl("settings", browserAdminPath()),
  // ADR-0075：api / api/auth / api/settings 三页已下线，仅存 api/explorer。
  apiExplorer: () => adminUrl("api/explorer", browserAdminPath()),
  codeEditorSettings: () =>
    adminUrl("settings/code-editor", browserAdminPath()),
  themesSettings: () =>
    adminUrl("settings/themes", browserAdminPath()),
  themeDraft: (id: string) =>
    adminUrl(`settings/themes/drafts/${id}`, browserAdminPath()),
  login: () => adminUrl("login", browserAdminPath()),
  logout: () => adminUrl("logout", browserAdminPath()),

  ajaxFeed: () => adminUrl("ajax/feed", browserAdminPath()),
  ajaxItems: () => adminUrl("ajax/items", browserAdminPath()),
  ajaxPages: () => adminUrl("ajax/pages", browserAdminPath()),
  ajaxPageOrder: () => adminUrl("ajax/pages/order", browserAdminPath()),
  ajaxPage: (id: string) => adminUrl(`ajax/pages/${id}`, browserAdminPath()),
  ajaxCategories: () => adminUrl("ajax/categories", browserAdminPath()),
  ajaxBooks: () => adminUrl("ajax/books", browserAdminPath()),
  ajaxBookInfo: () => adminUrl("ajax/book-info", browserAdminPath()),
  ajaxBookInfoItem: (id: string) =>
    adminUrl(`ajax/book-info/${id}`, browserAdminPath()),
  ajaxBookInfoPurge: (id: string) =>
    adminUrl(`ajax/book-info/${id}/purge`, browserAdminPath()),
  ajaxBookInfoGroups: () =>
    adminUrl("ajax/book-info/groups", browserAdminPath()),
  ajaxBookInfoReassign: () =>
    adminUrl("ajax/book-info/reassign", browserAdminPath()),
  ajaxBookInfoStatuses: () =>
    adminUrl("ajax/book-info/statuses", browserAdminPath()),
  ajaxMingCi: () => adminUrl("ajax/ming-ci", browserAdminPath()),
  ajaxMingCiItem: (id: string) =>
    adminUrl(`ajax/ming-ci/${id}`, browserAdminPath()),
  ajaxMingCiPurge: (id: string) =>
    adminUrl(`ajax/ming-ci/${id}/purge`, browserAdminPath()),
  ajaxMingCiGroups: () =>
    adminUrl("ajax/ming-ci/groups", browserAdminPath()),
  ajaxMingCiReassign: () =>
    adminUrl("ajax/ming-ci/reassign", browserAdminPath()),
  // 独立「本草」模块（ADR-0061）：无分组，故无 groups/reassign 端点。
  ajaxZhongYao: () => adminUrl("ajax/zhongyao", browserAdminPath()),
  ajaxZhongYaoItem: (id: string) =>
    adminUrl(`ajax/zhongyao/${id}`, browserAdminPath()),
  ajaxZhongYaoPurge: (id: string) =>
    adminUrl(`ajax/zhongyao/${id}/purge`, browserAdminPath()),
  // 独立「Pi 助手」模块（ADR-0077）：会话 CRUD + prompt/state 轮询。
  ajaxPi: () => adminUrl("ajax/pi", browserAdminPath()),
  ajaxPiSession: (id: string) =>
    adminUrl(`ajax/pi/${id}`, browserAdminPath()),
  ajaxPiPrompt: (id: string) =>
    adminUrl(`ajax/pi/${id}/prompt`, browserAdminPath()),
  ajaxPiState: (id: string) =>
    adminUrl(`ajax/pi/${id}/state`, browserAdminPath()),
  ajaxPiStream: (id: string) =>
    adminUrl(`ajax/pi/${id}/stream`, browserAdminPath()),
  // 继续空闲会话（turn_limit 后的「继续」）与「应用当前默认模型」。
  ajaxPiContinue: (id: string) =>
    adminUrl(`ajax/pi/${id}/continue`, browserAdminPath()),
  ajaxPiModel: (id: string) =>
    adminUrl(`ajax/pi/${id}/model`, browserAdminPath()),
  ajaxPiFacts: () => adminUrl("ajax/pi/facts", browserAdminPath()),
  ajaxPiFact: (id: string) =>
    adminUrl(`ajax/pi/facts/${id}`, browserAdminPath()),
  ajaxPiFactCorrect: (id: string) =>
    adminUrl(`ajax/pi/facts/${id}/correct`, browserAdminPath()),
  ajaxPiFactReviews: () => adminUrl("ajax/pi/facts/reviews", browserAdminPath()),
  ajaxPiFactSearch: (query: string) =>
    adminUrl(`ajax/pi/facts/search?q=${encodeURIComponent(query)}`, browserAdminPath()),
  ajaxPiNotes: () => adminUrl("ajax/pi/notes", browserAdminPath()),
  ajaxPiNote: (id: string) =>
    adminUrl(`ajax/pi/notes/${id}`, browserAdminPath()),
  ajaxPiNoteSearch: (query: string) =>
    adminUrl(`ajax/pi/notes/search?q=${encodeURIComponent(query)}`, browserAdminPath()),
  ajaxPiProjects: () => adminUrl("ajax/pi/projects", browserAdminPath()),
  ajaxPiProject: (id: string) =>
    adminUrl(`ajax/pi/projects/${id}`, browserAdminPath()),
  /** 标签字典（ADR-0086）：全局 settings，GET 读 / PUT 整份写。 */
  ajaxPiNoteTags: () => adminUrl("ajax/pi/note-tags", browserAdminPath()),
  ajaxPiTasks: () => adminUrl("ajax/pi/tasks", browserAdminPath()),
  ajaxPiTask: (id: string) =>
    adminUrl(`ajax/pi/tasks/${id}`, browserAdminPath()),
  ajaxPiTaskComplete: (id: string) =>
    adminUrl(`ajax/pi/tasks/${id}/complete`, browserAdminPath()),
  ajaxPiRules: () => adminUrl("ajax/pi/rules", browserAdminPath()),
  ajaxPiRule: (id: string) =>
    adminUrl(`ajax/pi/rules/${id}`, browserAdminPath()),
  ajaxPiRuleRun: (id: string) =>
    adminUrl(`ajax/pi/rules/${id}/run`, browserAdminPath()),
  /** 执行记录分页：`before` 是 `"<started_at>,<id>"` 复合游标（D12）。 */
  ajaxPiRuleRuns: (ruleId?: string, before?: string) => {
    const params = new URLSearchParams();
    if (ruleId) params.set("ruleId", ruleId);
    if (before) params.set("before", before);
    const query = params.toString();
    return adminUrl(query === "" ? "ajax/pi/rules/runs" : `ajax/pi/rules/runs?${query}`, browserAdminPath());
  },
  /** 通知中心：列表 + 未读数（一次返回）；`before` 是 `"<created_at>,<id>"`。 */
  ajaxPiNotifications: (options?: {before?: string; limit?: number}) => {
    const params = new URLSearchParams();
    if (options?.before) params.set("before", options.before);
    if (options?.limit !== undefined) params.set("limit", String(options.limit));
    const query = params.toString();
    return adminUrl(
      query === "" ? "ajax/pi/notifications" : `ajax/pi/notifications?${query}`,
      browserAdminPath(),
    );
  },
  ajaxPiNotificationRead: () => adminUrl("ajax/pi/notifications/read", browserAdminPath()),
  ajaxPiNotification: (id: string) =>
    adminUrl(`ajax/pi/notifications/${id}`, browserAdminPath()),
  ajaxPiAudit: () => adminUrl("ajax/pi/audit", browserAdminPath()),
  ajaxPiActions: () => adminUrl("ajax/pi/actions", browserAdminPath()),
  ajaxPiActionConfirm: (id: string) =>
    adminUrl(`ajax/pi/actions/${id}/confirm`, browserAdminPath()),
  ajaxPiActionCancel: (id: string) =>
    adminUrl(`ajax/pi/actions/${id}/cancel`, browserAdminPath()),
  ajaxPiUsage: () => adminUrl("ajax/pi/usage", browserAdminPath()),
  ajaxPiProviders: () => adminUrl("ajax/pi/providers", browserAdminPath()),
  ajaxPiProvider: (id: string) =>
    adminUrl(`ajax/pi/providers/${id}`, browserAdminPath()),
  ajaxPiProviderToggle: (id: string) =>
    adminUrl(`ajax/pi/providers/${id}/toggle`, browserAdminPath()),
  // ADR-0096：agent 预设 CRUD + 会话内切换。
  ajaxPiAgents: () => adminUrl("ajax/pi/agents", browserAdminPath()),
  // ADR-0097：对话页下拉专用窄端点（只返 id / name / description，守 pi-chat:read）。
  ajaxPiAgentOptions: () => adminUrl("ajax/pi/agent-options", browserAdminPath()),
  ajaxPiAgent: (id: string) =>
    adminUrl(`ajax/pi/agents/${id}`, browserAdminPath()),
  ajaxPiAgentToggle: (id: string) =>
    adminUrl(`ajax/pi/agents/${id}/toggle`, browserAdminPath()),
  // ADR-0098：把某条预设设为全局默认（新建会话首条消息前套用）。
  ajaxPiAgentDefault: (id: string) =>
    adminUrl(`ajax/pi/agents/${id}/default`, browserAdminPath()),
  // ADR-0100：共享底座人设更新（PATCH，叠加给全站所有 agent，在线维护免部署）。
  ajaxPiBasePersona: () => adminUrl("ajax/pi/base-persona", browserAdminPath()),
  // Pi 工具全局启停（用户 2026-11-26）：列表 GET + 单工具启停 PATCH（name 走路径）。
  ajaxPiTools: () => adminUrl("ajax/pi/tools", browserAdminPath()),
  ajaxPiToolToggle: (name: string) =>
    adminUrl(`ajax/pi/tools/${encodeURIComponent(name)}/toggle`, browserAdminPath()),
  // Pi 工具密钥写入（ADR-0102）：单工具 POST（name 走路径）。
  ajaxPiToolKey: (name: string) =>
    adminUrl(`ajax/pi/tools/${encodeURIComponent(name)}/key`, browserAdminPath()),
  // Pi 工具 url / 自定义 header 写入（ADR-0103）：单工具 POST（name 走路径）。
  ajaxPiToolUrl: (name: string) =>
    adminUrl(`ajax/pi/tools/${encodeURIComponent(name)}/url`, browserAdminPath()),
  ajaxPiToolHeaders: (name: string) =>
    adminUrl(`ajax/pi/tools/${encodeURIComponent(name)}/headers`, browserAdminPath()),
  ajaxPiSessionAgent: (sessionId: string) =>
    adminUrl(`ajax/pi/${sessionId}/agent`, browserAdminPath()),
  // 对话页模型下拉数据源（Workers AI 默认 + 启用的第三方，全站共享）。
  ajaxPiModels: () => adminUrl("ajax/pi/models", browserAdminPath()),
  // 独立「药材别名」模块（ADR-0064）：分组纯 UI 派生，无 groups/reassign 端点。
  ajaxYaoAlia: () => adminUrl("ajax/yao-alia", browserAdminPath()),
  ajaxYaoAliaItem: (id: string) =>
    adminUrl(`ajax/yao-alia/${id}`, browserAdminPath()),
  ajaxYaoAliaPurge: (id: string) =>
    adminUrl(`ajax/yao-alia/${id}/purge`, browserAdminPath()),
  // 独立「书本卷章」模块（ADR-0062）：卷章 CRUD + 正文 CRUD（正文按卷章窄范围取）。
  ajaxBookChapter: () => adminUrl("ajax/book-chapter", browserAdminPath()),
  ajaxBookChapterItem: (chapterId: string) =>
    adminUrl(`ajax/book-chapter/${chapterId}`, browserAdminPath()),
  ajaxBookChapterPurge: (chapterId: string) =>
    adminUrl(`ajax/book-chapter/${chapterId}/purge`, browserAdminPath()),
  ajaxBookChapterBodies: (chapterId: string) =>
    adminUrl(`ajax/book-chapter/${chapterId}/bodies`, browserAdminPath()),
  ajaxBookChapterBodyItem: (bodyId: string) =>
    adminUrl(`ajax/book-chapter/body/${bodyId}`, browserAdminPath()),
  ajaxBookChapterBodyPurge: (bodyId: string) =>
    adminUrl(`ajax/book-chapter/body/${bodyId}/purge`, browserAdminPath()),
  // 独立「方剂」模块（ADR-0065）：方剂 CRUD + 组成 CRUD（组成按方剂窄范围取）。
  ajaxFangYao: () => adminUrl("ajax/fang-yao", browserAdminPath()),
  ajaxFangYaoItem: (fangId: string) =>
    adminUrl(`ajax/fang-yao/${fangId}`, browserAdminPath()),
  ajaxFangYaoPurge: (fangId: string) =>
    adminUrl(`ajax/fang-yao/${fangId}/purge`, browserAdminPath()),
  ajaxFangYaoBodies: (fangId: string) =>
    adminUrl(`ajax/fang-yao/${fangId}/bodies`, browserAdminPath()),
  ajaxFangYaoBodyItem: (bodyId: string) =>
    adminUrl(`ajax/fang-yao/body/${bodyId}`, browserAdminPath()),
  ajaxFangYaoBodyPurge: (bodyId: string) =>
    adminUrl(`ajax/fang-yao/body/${bodyId}/purge`, browserAdminPath()),
  ajaxRbacRolePermissions: () =>
    adminUrl("ajax/rbac/role-permissions", browserAdminPath()),
  ajaxRbacUsers: () => adminUrl("ajax/rbac/users", browserAdminPath()),
  /**
   * 注册来源列表（`settings` 的 `signup_sources`）。只有 `PUT`：页面 SSR 直读，
   * 客户端只在「管理分组」弹层保存时提交整份数组。
   */
  ajaxSignupSources: () =>
    adminUrl("ajax/signup-sources", browserAdminPath()),
  ajaxRbacUserRoles: () => adminUrl("ajax/rbac/user-roles", browserAdminPath()),
  ajaxRbacRoles: () => adminUrl("ajax/rbac/roles", browserAdminPath()),
  ajaxRbacRoleName: () => adminUrl("ajax/rbac/role-name", browserAdminPath()),
  ajaxRbacRoleCode: () => adminUrl("ajax/rbac/role-code", browserAdminPath()),
  ajaxRbacRoleDelete: () => adminUrl("ajax/rbac/role-delete", browserAdminPath()),
  ajaxRbacRoleLogin: () => adminUrl("ajax/rbac/role-login", browserAdminPath()),
  ajaxRbacRoleMember: () => adminUrl("ajax/rbac/role-member", browserAdminPath()),
  ajaxRbacUserCreate: () => adminUrl("ajax/rbac/user-create", browserAdminPath()),
  ajaxRbacUserDelete: () => adminUrl("ajax/rbac/user-delete", browserAdminPath()),
  ajaxRbacUserBan: () => adminUrl("ajax/rbac/user-ban", browserAdminPath()),
  ajaxRbacUserCredentials: () =>
    adminUrl("ajax/rbac/user-credentials", browserAdminPath()),
  ajaxRbacUserCredentialCreate: () =>
    adminUrl("ajax/rbac/user-credential-create", browserAdminPath()),
  ajaxRbacUserCredentialRevoke: () =>
    adminUrl("ajax/rbac/user-credential-revoke", browserAdminPath()),
  ajaxRbacUserPasswordReset: () =>
    adminUrl("ajax/rbac/user-password-reset", browserAdminPath()),
  ajaxRbacUserProfile: () =>
    adminUrl("ajax/rbac/user-profile", browserAdminPath()),
  /**
   * 权限树管理页：单端全量行、批量保存、导出 SQL（票据 04）。
   * 端随请求走——读挂 `?audience=`，存放在请求体里（ADR-0039 D3）。
   *
   * 查询串必须拼在 `adminUrl()` 之外：该函数按整串末尾补斜杠，
   * 写进参数会被补成 `?audience=desktop/`，服务端判不出端。
   */
  ajaxRbacPermissionTree: (audience: PermissionAudience) =>
    `${adminUrl("ajax/rbac/permission-tree", browserAdminPath())}?audience=${audience}`,
  ajaxRbacPermissionTreeSave: () =>
    adminUrl("ajax/rbac/permission-tree/save", browserAdminPath()),
  ajaxRbacPermissionTreeExport: (audience: PermissionAudience) =>
    `${adminUrl("ajax/rbac/permission-tree/export", browserAdminPath())}?audience=${audience}`,
  ajaxCredentialLogin: () =>
    adminUrl("ajax/auth/credential-login", browserAdminPath()),
  ajaxAnnotationMarkersList: () =>
    adminUrl("ajax/annotation-markers/list", browserAdminPath()),
  ajaxAnnotationMarkersCreate: () =>
    adminUrl("ajax/annotation-markers/create", browserAdminPath()),
  ajaxAnnotationMarkersUpdate: () =>
    adminUrl("ajax/annotation-markers/update", browserAdminPath()),
  ajaxAnnotationMarkersDelete: () =>
    adminUrl("ajax/annotation-markers/delete", browserAdminPath()),
  ajaxVolumes: () => adminUrl("ajax/volumes", browserAdminPath()),
  /** TCM: 条文反向引用某方剂（section 的 fangList / 正文标记含方剂名）。 */
  ajaxTcmFangReferences: () =>
    adminUrl("ajax/tcm/fang-references", browserAdminPath()),
  /** 设备总览（跨账号），以及吊销 / 恢复单台设备。 */
  ajaxDevices: () => adminUrl("ajax/devices", browserAdminPath()),
  ajaxDeviceRevoke: () => adminUrl("ajax/devices/revoke", browserAdminPath()),
  ajaxDeviceRestore: () => adminUrl("ajax/devices/restore", browserAdminPath()),
  /** 版本配置 + 灰度规则：读取与保存。 */
  ajaxAppVersions: () => adminUrl("ajax/app-versions", browserAdminPath()),
  ajaxAppVersionsSave: () =>
    adminUrl("ajax/app-versions/save", browserAdminPath()),
  /** 历史包（R2 里上传过的 APK）：列表与删除。 */
  ajaxAppVersionsApks: () =>
    adminUrl("ajax/app-versions/apks", browserAdminPath()),
  /** 关于页内容（ext_app_about_info）：整表读取与保存。 */
  ajaxAppAbout: () => adminUrl("ajax/app-about", browserAdminPath()),
  ajaxAppAboutSave: () =>
    adminUrl("ajax/app-about/save", browserAdminPath()),
  /** 登录管理（app_login_methods 配置）：读取与保存（ADR-0050）。 */
  ajaxLoginMethods: () => adminUrl("ajax/login-methods", browserAdminPath()),
  ajaxLoginMethodsSave: () =>
    adminUrl("ajax/login-methods/save", browserAdminPath()),
  /** 邮件设置（mail_settings 配置）：读取发信地址与模板、保存。 */
  ajaxMailSettings: () => adminUrl("ajax/mail-settings", browserAdminPath()),
  ajaxMailSettingsSave: () =>
    adminUrl("ajax/mail-settings/save", browserAdminPath()),
  /** App 缓存控制面：读取控制项、保存、清空（全部或单桶）。 */
  ajaxCache: () => adminUrl("ajax/cache", browserAdminPath()),
  ajaxCacheSave: () => adminUrl("ajax/cache/save", browserAdminPath()),
  ajaxCachePurge: () => adminUrl("ajax/cache/purge", browserAdminPath()),
  /** 登录时间日志：按起止时间读取（ADR-0023）。 */
  ajaxLoginLogs: () => adminUrl("ajax/login-logs", browserAdminPath()),
  /** 公告管理：按标签读取列表，以及新建/编辑/改状态。 */
  ajaxAnnouncements: () => adminUrl("ajax/announcements", browserAdminPath()),
  ajaxAnnouncementsSave: () =>
    adminUrl("ajax/announcements/save", browserAdminPath()),
  /** Cloudflare 使用情况看板：一次打开取一份快照（三分区）。 */
  cloudUsage: () => adminUrl("cloud-usage", browserAdminPath()),
  ajaxCloudUsage: () => adminUrl("ajax/cloud-usage", browserAdminPath()),
  /** Cloudflare API Token：GET 状态 / POST 保存 / DELETE 清除。 */
  ajaxCloudUsageToken: () =>
    adminUrl("ajax/cloud-usage/token", browserAdminPath()),
  ajaxReview: () => adminUrl("ajax/review", browserAdminPath()),
  ajaxReviewItem: (id: string) =>
    adminUrl(`ajax/review/${id}`, browserAdminPath()),
  ajaxReviewCorrections: () =>
    adminUrl("ajax/review/corrections", browserAdminPath()),
  ajaxReviewCorrection: (id: string) =>
    adminUrl(`ajax/review/corrections/${id}`, browserAdminPath()),
  review: () => adminUrl("review", browserAdminPath()),
  reviewItem: (id: string) => adminUrl(`review/${id}`, browserAdminPath()),
  ajaxAudit: () => adminUrl("ajax/audit", browserAdminPath()),
  ajaxAuditItem: (id: string) =>
    adminUrl(`ajax/audit/${id}`, browserAdminPath()),
  audit: () => adminUrl("audit", browserAdminPath()),
  auditItem: (id: string) => adminUrl(`audit/${id}`, browserAdminPath()),
  ajaxSiteFiles: () => adminUrl("ajax/site-files", browserAdminPath()),
  ajaxSiteFile: (id: string) =>
    adminUrl(`ajax/site-files/${id}`, browserAdminPath()),
  ajaxPreviewSiteFile: () =>
    adminUrl("ajax/site-files/preview", browserAdminPath()),
  ajaxPublishSiteFile: (id: string) =>
    adminUrl(`ajax/site-files/${id}/publish`, browserAdminPath()),
  ajaxResetSiteFile: (id: string) =>
    adminUrl(`ajax/site-files/${id}/reset`, browserAdminPath()),
  ajaxR2Ops: () => adminUrl("ajax/r2-ops", browserAdminPath()),
  ajaxThemes: () => adminUrl("ajax/themes", browserAdminPath()),
  ajaxTheme: (id: string) =>
    adminUrl(`ajax/themes/${id}`, browserAdminPath()),
  ajaxThemePreview: (id: string) =>
    adminUrl(`ajax/themes/${id}/preview`, browserAdminPath()),
  ajaxThemePurge: (id: string) =>
    adminUrl(`ajax/themes/${id}/purge`, browserAdminPath()),
  ajaxPagePurge: (id: string) =>
    adminUrl(`ajax/pages/${id}/purge`, browserAdminPath()),
  ajaxThemeDraft: (id: string) =>
    adminUrl(`ajax/themes/drafts/${id}`, browserAdminPath()),
  ajaxThemeDraftPreview: (id: string) =>
    adminUrl(`ajax/themes/drafts/${id}/preview`, browserAdminPath()),
};

/**
 * Public urls
 */
function webItem(
  itemId: string,
  _itemTitle: string | null = null,
  baseUrl: any = '/',
  _locale: any = 'en',
) {
  // novel-cms: the id alone. A slug taken from the title came out
  // percent-encoded for Chinese titles (slugify strips them, and the fallback
  // deliberately keeps the characters) and moved whenever a chapter was renamed.
  // `getIdFromSlug` only ever reads the trailing id, so dropping the slug keeps
  // every existing link working — and canonical now points here, folding the old
  // pretty URLs into one address.
  return urlJoin(baseUrl, `/i/${itemId}/`);
}

export const PUBLIC_URLS = {
  webFeed: (baseUrl: any = '/') => {
    return urlJoin(baseUrl, '/');
  },
  rssFeed: (baseUrl: any='/') => {
    return urlJoin(baseUrl, '/rss/');
  },
  rssFeedStylesheet: (baseUrl: any='/') => {
    return urlJoin(baseUrl, '/rss/stylesheet/');
  },
  jsonFeed: (baseUrl: any='/') => {
    return urlJoin(baseUrl, 'json/');
  },
  jsonFeedOpenApiYaml: (baseUrl: any = '/') => {
    return urlJoin(baseUrl, `${API_BASE_PATH}openapi.yaml`);
  },
  jsonFeedOpenApiHtml: (baseUrl: any = '/') => {
    return urlJoin(baseUrl, API_BASE_PATH);
  },
  apiReference: (baseUrl: any = '/') => urlJoin(baseUrl, API_BASE_PATH),
  apiOpenApiJson: (baseUrl: any = '/') =>
    urlJoin(baseUrl, `${API_BASE_PATH}openapi.json`),
  apiOpenApiYaml: (baseUrl: any = '/') =>
    urlJoin(baseUrl, `${API_BASE_PATH}openapi.yaml`),
  apiLlms: (baseUrl: any = '/') =>
    urlJoin(baseUrl, `${API_BASE_PATH}llms.txt`),
  apiLlmsFull: (baseUrl: any = '/') =>
    urlJoin(baseUrl, `${API_BASE_PATH}llms-full.txt`),
  webItem,
  jsonItem: (itemId: any, itemTitle: any = null, baseUrl: any = '/', locale: any = 'en') => {
    return urlJoin(webItem(itemId, itemTitle, baseUrl, locale), 'json/');
  },
  rssItem: (itemId: any, itemTitle: any = null, baseUrl: any = '/', locale: any = 'en') => {
    return urlJoin(webItem(itemId, itemTitle, baseUrl, locale), 'rss/');
  },
};
