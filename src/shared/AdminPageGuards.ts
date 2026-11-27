/**
 * 后台页面 → 守卫码 静态目录（2026-11，用户「链路收敛」方向 1）。
 *
 * 与 `src/server/admin/pc-interfaces.ts` 同构：这里是**只读**目录，运行时权威
 * 仍在各 `.astro` 页面自己的 `requirePagePermission(Astro.locals, …, …)` 调用。
 * 测试 `tests/unit/admin-page-guards.test.ts` 的「admin page guard catalog」
 * 分组逐行核对目录与实际页面文件一致——改某页守卫码而忘同步目录时测试直接红，
 * 这正是「链路太长、容易漏改」的兜底：看目录就能知道每页要什么码，不必逐个翻
 * 页面文件。
 *
 * 键 = 相对 `[adminPath]` 的路由路径（无前导斜杠，与权限树页面节点 `path`、
 * 菜单行 `path` 的形状一致）；详情页（如 `items/[itemId]`）复用其列表页的门码。
 * 首页、`login`、`account`、`forbidden`、`api/oauth` 等 7 个页面不设门码，故不在
 * 本目录（它们要么公开，要么只校验登录态）。
 * 页面守卫码与菜单/权限树 `entry_code` 的「同一把锁」一致性由
 * `tests/unit/admin-page-guards.test.ts` 既有分组另行保证。
 */

import {PERMISSION_CODES, type PermissionCode} from "./Constants";

/** 相对 `[adminPath]` 的路由路径 → 该页守卫用的权限码。 */
export const ADMIN_PAGE_GUARDS: Readonly<Record<string, PermissionCode>> = {
  announcements: PERMISSION_CODES.SYSTEM_ANNOUNCEMENT_READ,
  "annotation-markers": PERMISSION_CODES.CONTENT_ANNOTATION_MARKERS_MANAGE,
  // `api` / `api/auth` / `api/settings` 三页已随 ADR-0075 下线，仅存 explorer。
  "api/explorer": PERMISSION_CODES.SYSTEM_API_MANAGE,
  "app-about": PERMISSION_CODES.SYSTEM_APP_ABOUT_READ,
  "app-versions": PERMISSION_CODES.SYSTEM_APP_VERSION_READ,
  audit: PERMISSION_CODES.CONTENT_AUDIT_READ,
  "audit/[itemId]": PERMISSION_CODES.CONTENT_AUDIT_READ,
  "book-info": PERMISSION_CODES.CONTENT_BOOK_READ,
  // 独立「书本卷章」页（ADR-0062）：专属码，与小说章节 `content:chapter:*` 分开。
  "book-chapter": PERMISSION_CODES.CONTENT_BOOK_CHAPTER_READ,
  "ming-ci": PERMISSION_CODES.CONTENT_TERM_READ,
  cache: PERMISSION_CODES.SYSTEM_CACHE_MANAGE,
  "channels/primary": PERMISSION_CODES.CONTENT_CHANNEL_MANAGE,
  "cloud-usage": PERMISSION_CODES.SYSTEM_CLOUD_USAGE_READ,
  devices: PERMISSION_CODES.SYSTEM_DEVICE_READ,
  "items/[itemId]": PERMISSION_CODES.CONTENT_CHAPTER_READ,
  "items/list": PERMISSION_CODES.CONTENT_CHAPTER_READ,
  "items/new": PERMISSION_CODES.CONTENT_CHAPTER_READ,
  "login-logs": PERMISSION_CODES.SYSTEM_LOGIN_LOG_READ,
  "login-methods": PERMISSION_CODES.SYSTEM_APP_LOGIN_METHODS_READ,
  pages: PERMISSION_CODES.CONTENT_PAGE_MANAGE,
  "pages/[pageId]": PERMISSION_CODES.CONTENT_PAGE_MANAGE,
  "pages/new": PERMISSION_CODES.CONTENT_PAGE_MANAGE,
  rbac: PERMISSION_CODES.SYSTEM_ROLE_MANAGE,
  "rbac/audit": PERMISSION_CODES.SYSTEM_ROLE_MANAGE,
  review: PERMISSION_CODES.CONTENT_REVIEW_MANAGE,
  "review/[itemId]": PERMISSION_CODES.CONTENT_REVIEW_MANAGE,
  settings: PERMISSION_CODES.CONTENT_SETTINGS_MANAGE,
  "settings/code-editor": PERMISSION_CODES.CONTENT_SETTINGS_MANAGE,
  "settings/themes": PERMISSION_CODES.CONTENT_SETTINGS_MANAGE,
  "settings/themes/drafts/[draftId]": PERMISSION_CODES.CONTENT_SETTINGS_MANAGE,
  "site-files": PERMISSION_CODES.CONTENT_SITE_FILE_MANAGE,
  "site-files/[siteFileId]": PERMISSION_CODES.CONTENT_SITE_FILE_MANAGE,
  "site-files/new": PERMISSION_CODES.CONTENT_SITE_FILE_MANAGE,
  users: PERMISSION_CODES.SYSTEM_USER_MANAGE,
  webhooks: PERMISSION_CODES.SYSTEM_WEBHOOK_MANAGE,
  "webhooks/deliveries": PERMISSION_CODES.SYSTEM_WEBHOOK_MANAGE,
  "webhooks/endpoints": PERMISSION_CODES.SYSTEM_WEBHOOK_MANAGE,
  "webhooks/events": PERMISSION_CODES.SYSTEM_WEBHOOK_MANAGE,
  // 独立「药材别名」页（ADR-0064）。专属码，与 items-中药的 `content:yao:*`
  // 授权边界独立；路由名 yao-alia。
  "yao-alia": PERMISSION_CODES.CONTENT_YAO_ALIA_READ,
  // 独立「方剂」页（ADR-0065）。专属码 content:fang-yao:*，与既有 items-方剂
  // （路由 fangs / content:fang:*）授权边界独立；路由名 fang-yao。
  "fang-yao": PERMISSION_CODES.CONTENT_FANG_YAO_READ,
  // 独立「本草」页（ADR-0061）。复用既有 content:yao:* 码（决策 7），与 items-中药
  // （tcm_kind='yao'，路由 yao）并行共存、互不迁移；路由名 zhongyao 与 items-中药区分。
  zhongyao: PERMISSION_CODES.CONTENT_YAO_READ,
  // Pi 模块 9 个独立权限页（ADR-0078）：旧单页 pi 拆为 9 子页，各用自己
  // 的 :read 码守卫；旧 content:pi:read 随单页退役。
  'pi/chat': PERMISSION_CODES.CONTENT_PI_CHAT_READ,
  'pi/memory': PERMISSION_CODES.CONTENT_PI_MEMORY_READ,
  'pi/notes': PERMISSION_CODES.CONTENT_PI_NOTES_READ,
  'pi/tasks': PERMISSION_CODES.CONTENT_PI_TASKS_READ,
  'pi/rules': PERMISSION_CODES.CONTENT_PI_RULES_READ,
  'pi/audit': PERMISSION_CODES.CONTENT_PI_AUDIT_READ,
  'pi/pending': PERMISSION_CODES.CONTENT_PI_PENDING_READ,
  'pi/providers': PERMISSION_CODES.CONTENT_PI_PROVIDERS_READ,
  'pi/usage': PERMISSION_CODES.CONTENT_PI_USAGE_READ,
  'pi/agents': PERMISSION_CODES.CONTENT_PI_AGENTS_READ,
  // 底座人设独立页（拆页）：复用 agents 的 read 码（底座与预设同属配置域、授权边界
  // 一致均只授超管），不新增权限码。漏登此行会被 covers-every-guarded-page 测试锁红。
  'pi/base-persona': PERMISSION_CODES.CONTENT_PI_AGENTS_READ,
  // 工具管理独立页（全局启停）：同上复用 agents 的 read 码（工具与预设/底座同属配置域），
  // 不新增权限码。漏登此行会被 covers-every-guarded-page 测试锁红。
  'pi/tools': PERMISSION_CODES.CONTENT_PI_AGENTS_READ,
};
