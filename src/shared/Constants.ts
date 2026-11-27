import {adminUrl, browserAdminPath} from "./AdminPath";

export const STATUSES = {
  PUBLISHED: 1,
  UNPUBLISHED: 2,
  DELETED: 3,
  UNLISTED: 4,
};

/**
 * 会员书状态码（原 `ext_book_status` 0143 种子行 code=10；该字典随 ADR-0072 退役，
 * 改由常量承载，`tcm/reads.ts` 的会员门用它判 `channels.status`）。
 */
export const MEMBER_BOOK_STATUS = 10;

export const SETTINGS_CATEGORIES = {
  SUBSCRIBE_METHODS: 'subscribeMethods',
  WEB_GLOBAL_SETTINGS: 'webGlobalSettings',
  CUSTOM_CODE: 'customCode',
  ANALYTICS: 'analytics',
  ACCESS: 'access',
  API_SETTINGS: 'apiSettings',
  CONTENT_REVIEW: 'contentReview',
  ITEM_EDITOR_SECTIONS: 'itemEditorSections',
  /** Pi 笔记标签字典（ADR-0086）：全局共享，data = PiNoteTag[] JSON。 */
  PI_NOTE_TAGS: 'pi_note_tags',
  APP_LOGIN_METHODS: 'app_login_methods',
  APP_CACHE_CONTROL: 'app_cache_control',
  /**
   * 邮件发信配置：发信地址 / 发信名称 / 主题模板 / 正文模板。
   * 只放非 secret 项——Resend API Key 走 Workers secret，永不进 DB。
   */
  MAIL_SETTINGS: 'mail_settings',
  /**
   * 后台用户页的分组列表（注册来源）。数据是 `[{value, label}]` 数组，
   * 左栏分组与账号详情的来源下拉都从这里派生；可在「新建分组」弹层里增删。
   */
  SIGNUP_SOURCES: 'signup_sources',
  /**
   * 后台「书本信息」页的分组列表（ADR-0059）。数据是 `{groups:[{key,label,sort}]}`
   * 对象，左栏 AdminGroupTree 的分组从这里派生；书的归属是自身 `case_division`
   * （= 分组 `key`）。可在「新建分组」弹层里增删改名排序。
   */
  BOOK_GROUPS: 'book_groups',
  /**
   * 后台「书本信息」页的状态清单（ADR-0058：迁移 0173/0174）。数据是
   * `{statuses:[{value,label,sort}]}` 对象，状态下拉与校验从这里派生；书的
   * `hot_book`（NOT NULL）存的是状态 `value`。可在「状态管理」弹层里增删改名排序。
   */
  BOOK_INFO_STATUSES: 'book_info_statuses',
  /**
   * 后台「名词」页的分组清单（ADR-0060）。数据是 `{groups:[{key,label,sort}]}`
   * 对象，左栏 AdminGroupTree 的分组从这里派生；名词的归属是自身 `ming_ci_type`
   * （= 分组 `key`）。可在「新建分组」弹层里增删改名排序。
   */
  MINGCI_GROUPS: 'mingci_groups',
};

export const DEFAULT_ITEMS_PER_PAGE = 20;
export const MAX_ITEMS_PER_PAGE = 300;
/** D1 单条语句最多 100 个绑定参数（Cloudflare 平台上限）。 */
export const D1_MAX_BOUND_PARAMS = 100;
export const ITEMS_SORT_ORDERS = {
  OLDEST_FIRST: 'oldest_first',
  NEWEST_FIRST: 'newest_first',
};

export const CODE_TYPES = {
  SHARED: 'shared',
  THEMES: 'themes',
};

export const CODE_FILES = {
  WEB_HEADER: 'webHeader',
  WEB_BODY_START: 'webBodyStart',
  WEB_BODY_END: 'webBodyEnd',
  WEB_FEED: 'webFeed',
  WEB_ITEM: 'webItem',
  WEB_HOME: 'webHome',
  RSS_STYLESHEET: 'rssStylesheet',
};

export const PREDEFINED_SUBSCRIBE_METHODS = {
  'apple podcasts': {
    name: 'Apple Podcasts',
    type: 'apple podcasts',
    url: '',
    image: '/assets/brands/subscribe/apple.jpg',
    enabled: true,
    editable: true,
  },
  'spotify': {
    name: 'Spotify',
    type: 'spotify',
    url: '',
    image: '/assets/brands/subscribe/spotify.jpg',
    enabled: true,
    editable: true,
  },
  'google podcasts': {
    name: 'Google Podcasts',
    type: 'google podcasts',
    url: '',
    image: '/assets/brands/subscribe/google.png',
    enabled: true,
    editable: true,
  },
  'amazon music': {
    name: 'Amazon Music',
    type: 'amazon music',
    url: '',
    image: '/assets/brands/subscribe/amazon.jpg',
    enabled: true,
    editable: true,
  },
  'overcast': {
    name: 'Overcast',
    type: 'overcast',
    url: '',
    image: '/assets/brands/subscribe/overcast.jpg',
    enabled: true,
    editable: true,
  },
  'pocket casts': {
    name: 'Pocket Casts',
    type: 'pocket casts',
    url: '',
    image: '/assets/brands/subscribe/pocketcasts.jpg',
    enabled: true,
    editable: true,
  },
  'castro': {
    name: 'Castro',
    type: 'castro',
    url: '',
    image: '/assets/brands/subscribe/castro.jpg',
    enabled: true,
    editable: true,
  },
  'listen notes': {
    name: 'Listen Notes',
    type: 'listen notes',
    url: '',
    image: '/assets/brands/subscribe/listennotes.jpg',
    enabled: true,
    editable: true,
  },
  'rss': {
    name: 'RSS',
    type: 'rss',
    url: '',
    image: '/assets/brands/subscribe/rss.png',
    enabled: true,
    editable: true,
  },
  'json': {
    name: 'JSON',
    type: 'json',
    url: '',
    image: '/assets/brands/subscribe/json.png',
    enabled: true,
    editable: true,
  },
  'custom': {
    name: 'Custom',
    type: 'custom',
    url: '',
    image: '/assets/brands/subscribe/custom.png',
    enabled: true,
    editable: true,
  },
};

export const OUR_BRAND = {
  domain: 'microfeed.org',
  brandName: 'microfeed',
  documentationWebsite: 'https://docs.microfeed.org/',
  githubRepository: 'https://github.com/microfeed/microfeed',
  whatsnewEndpoint: 'https://www.microfeed.org/json/',
  whatsnewWebsite: 'https://www.microfeed.org',
  exampleCdnUrl: 'https://media-cdn.microfeed.org',
};

export const ENCLOSURE_CATEGORIES = {
  AUDIO: 'audio',
  DOCUMENT: 'document',
  VIDEO: 'video',
  IMAGE: 'image',
  EXTERNAL_URL: 'external_url',
};
export const ENCLOSURE_CATEGORIES_DICT = {
  [ENCLOSURE_CATEGORIES.AUDIO]: {
    name: 'audio',
    fileTypes: ['mp3', 'm4b', 'flac'],
  },
  [ENCLOSURE_CATEGORIES.VIDEO]: {
    name: 'video',
    fileTypes: ['mp4'],
  },
  [ENCLOSURE_CATEGORIES.DOCUMENT]: {
    name: 'document',
    fileTypes: ['pdf', 'docx', 'doc', 'xlsx', 'ppt', 'pptx', 'txt'],
  },
  [ENCLOSURE_CATEGORIES.IMAGE]: {
    name: 'image',
    fileTypes: ['png', 'jpg', 'jpeg', 'gif', 'heic', 'cr2'],
  },
  [ENCLOSURE_CATEGORIES.EXTERNAL_URL]: {
    name: 'external url',
    fileTypes: [],
  },
};

export const SUPPORTED_ENCLOSURE_CATEGORIES = [
  ENCLOSURE_CATEGORIES.AUDIO,
  ENCLOSURE_CATEGORIES.VIDEO,
  ENCLOSURE_CATEGORIES.DOCUMENT,
  ENCLOSURE_CATEGORIES.IMAGE,
  ENCLOSURE_CATEGORIES.EXTERNAL_URL,
];

export const ADMIN_MENU_CODES = {
  ADMIN_HOME: 'admin_home',
  EDIT_CHANNEL: 'edit_channel',
  ALL_ITEMS: 'all_items',
  REVIEW: 'review',
  AUDIT: 'audit',
  PAGES: 'pages',
  BOOK_INFO: 'book_info',
  MING_CI: 'ming_ci',
  // 独立「本草」页（ADR-0061）。侧栏行由页面节点 `page_zhong_yao` 驱动，
  // `menuCodeFromNodeCode` 去前缀得 `zhong_yao`，即本菜单码（与 MING_CI 同款）。
  // 复用既有 `content:yao:*` 权限码，本键只用于 `activeNavItem` 高亮，非权限。
  ZHONG_YAO: 'zhong_yao',
  // 独立「书本卷章」页（ADR-0062）。侧栏行由页面节点 `page_book_chapter` 驱动，
  // 与 MING_CI / ZHONG_YAO 同款：本键只用于 `activeNavItem` 高亮，非权限。
  BOOK_CHAPTER: 'book_chapter',
  // 独立「药材别名」页（ADR-0064）。侧栏行由页面节点 `page_yao_alia` 驱动，
  // `menuCodeFromNodeCode` 去前缀得 `yao_alia`，即本菜单码。本键只用于
  // `activeNavItem` 高亮；授权走专属码 `content:yao-alia:*`，不与已退役的
  // 手工别名页共用码。
  YAO_ALIA: 'yao_alia',
  // 独立「方剂」页（ADR-0065）。侧栏行由页面节点 `page_fang_yao` 驱动，
  // `menuCodeFromNodeCode` 去前缀得 `fang_yao`，即本菜单码。本键只用于
  // `activeNavItem` 高亮；授权走专属码 `content:fang-yao:*`，不复用 legacy
  // fangs 页的 `content:fang:*`。
  FANG_YAO: 'fang_yao',
  SITE_FILES: 'site_files',
  API: 'api',
  WEBHOOKS: 'webhooks',
  RBAC: 'rbac',
  RBAC_AUDIT: 'rbac_audit',
  USERS: 'users',
  SETTINGS: 'settings',
  ANNOTATION_MARKERS: 'annotation_markers',
  DEVICES: 'devices',
  APP_VERSIONS: 'app_versions',
  APP_ABOUT: 'app_about',
  APP_LOGIN_METHODS: 'login_methods',
  APP_CACHE: 'app_cache',
  LOGIN_LOGS: 'login_logs',
  ANNOUNCEMENTS: 'announcements',
  CLOUD_USAGE: 'cloud_usage',
  // Pi 模块拆为 9 个独立权限页（ADR-0078）：旧单页码 PI 退役（page_pi 已降级为
  // 嵌套分组 group_pi，分组不参与 ADMIN_MENU_CODES 不变量），改设 9 子码各对应
  // 一个子页节点 page_pi_<x>，仅用于 `activeNavItem` 高亮，非权限。
  PI_CHAT: 'pi_chat',
  PI_MEMORY: 'pi_memory',
  PI_NOTES: 'pi_notes',
  PI_TASKS: 'pi_tasks',
  PI_RULES: 'pi_rules',
  PI_AUDIT: 'pi_audit',
  PI_PENDING: 'pi_pending',
  PI_PROVIDERS: 'pi_providers',
  PI_USAGE: 'pi_usage',
  PI_AGENTS: 'pi_agents',
  // 独立「共享底座人设」页（ADR-0100 D5 拆页）：底座是全局系统级配置，从 agents 页
  // 迁出自成第 11 个 Pi 子页。菜单码仅用于 activeNavItem 高亮，非权限；授权复用
  // agents 的 content:pi-agents:read|manage（底座与预设同属配置域，边界一致）。
  PI_BASE_PERSONA: 'pi_basepersona',
  // 独立「工具管理」页（用户 2026-11-26 全局启停）：工具是全站系统级配置（禁用后所有
  // agent 都见不到），从 agents 页迁出自成第 12 个 Pi 子页。菜单码仅用于 activeNavItem
  // 高亮，非权限；授权复用 agents 的 content:pi-agents:read|manage（同属配置域）。
  PI_TOOLS: 'pi_tools',
} as const;

/**
 * The full RBAC permission catalog, mirrored from `RBAC_PERMISSIONS` in
 * `src/server/rbac/seed.ts` (which mirrors the SQL seeds). The two are kept
 * equal by `tests/unit/admin-endpoint-guards.test.ts`.
 *
 * A guarded page or endpoint passes its code as a {@link PermissionCode}, so a
 * typo or a code that no catalog row defines becomes a compile error instead of
 * a silently-always-403 guard. The wildcard `"*"` is included so a guard may
 * still express "full access" where that is intended.
 */
export const PERMISSION_CODES = {
  CONTENT_BOOK_CREATE: 'content:book:create',
  CONTENT_BOOK_READ: 'content:book:read',
  CONTENT_BOOK_UPDATE: 'content:book:update',
  CONTENT_BOOK_DELETE: 'content:book:delete',
  // 分类只剩读码（`content:category:read`）：分类看板随 ADR-0069 退役，该码重挂到
  // 隐藏页 page_content_api；写码（create/update/delete/order）一并退役。
  CONTENT_CATEGORY_READ: 'content:category:read',
  CONTENT_CHAPTER_CREATE: 'content:chapter:create',
  CONTENT_CHAPTER_READ: 'content:chapter:read',
  CONTENT_CHAPTER_UPDATE: 'content:chapter:update',
  CONTENT_CHAPTER_DELETE: 'content:chapter:delete',
  SYSTEM_USER_MANAGE: 'system:user:manage',
  SYSTEM_ROLE_MANAGE: 'system:role:manage',
  CONTENT_SETTINGS_MANAGE: 'content:settings:manage',
  SYSTEM_WEBHOOK_MANAGE: 'system:webhook:manage',
  CONTENT_CHANNEL_MANAGE: 'content:channel:manage',
  CONTENT_REVIEW_MANAGE: 'content:review:manage',
  CONTENT_AUDIT_READ: 'content:audit:read',
  CONTENT_PAGE_MANAGE: 'content:page:manage',
  CONTENT_SITE_FILE_MANAGE: 'content:site_file:manage',
  MEDIA_FILE_MANAGE: 'media:file:manage',
  SYSTEM_API_MANAGE: 'system:api:manage',
  // App 内容端点按内容域细分的门码（migration 0131，原 `app:mobile:access`
  // 一门管 8 条内容端点，粒度过粗：只想发某一块的数据做不到）。一个码对应
  // 一个用途，分发见 `src/server/api/api-permissions.ts` 的 DOMAIN_RULES：
  //   导航读取  GetNav
  //   提示样式  GetTipsStyleConfig
  //   章节目录  GetBookChapter
  //   章节内容  GetChapterContent
  //   中药方剂  GetBookIdFang
  //   中药数据  GetAllZhongYao / GetAliaZhongYao
  // 与 APP_SEARCH_* / APP_MINGCI_VIEW 同族：App 能力权限，不进 ext_menu，
  // 作为 `ext_permission_nodes` 的 `kind='code'` 节点承接，不默认授予角色。
  APP_NAV_READ: 'app:nav:read',
  APP_STYLE_READ: 'app:style:read',
  APP_CHAPTER_READ: 'app:chapter:read',
  APP_CONTENT_READ: 'app:content:read',
  APP_FANG_READ: 'app:fang:read',
  APP_ZHONGYAO_READ: 'app:zhongyao:read',
  CONTENT_ANNOTATION_MARKERS_READ: 'content:annotation-markers:read',
  CONTENT_ANNOTATION_MARKERS_MANAGE: 'content:annotation-markers:manage',
  CONTENT_YAO_READ: 'content:yao:read',
  CONTENT_YAO_MANAGE: 'content:yao:manage',
  CONTENT_TERM_READ: 'content:term:read',
  CONTENT_TERM_MANAGE: 'content:term:manage',
  // 独立「书本卷章」模块（ADR-0062 决策 8）。不复用 `content:chapter:*`
  // （已被小说章节机制占用）也不复用 `content:book:*`（book-info 占用）；
  // `content:book-chapter:*` 与路由 `book-chapter` 同源、授权边界独立。
  CONTENT_BOOK_CHAPTER_READ: 'content:book-chapter:read',
  CONTENT_BOOK_CHAPTER_MANAGE: 'content:book-chapter:manage',
  // 独立「药材别名」模块（ADR-0064）。不复用已退役的手工别名页的码，也不复用
  // `content:yao:*`（yao/zhongyao 占用）与 `content:book:*`；
  // `content:yao-alia:*` 与路由 `yao-alia` 同源、授权边界独立。
  CONTENT_YAO_ALIA_READ: 'content:yao-alia:read',
  CONTENT_YAO_ALIA_MANAGE: 'content:yao-alia:manage',
  // 独立「方剂」模块（ADR-0065 决策 8）。不复用 legacy fangs 页的 `content:fang:*`、
  // `content:chapter:*`（小说章节）、`content:book:*`（book-info）也不复用
  // `content:yao:*`（中药）；`content:fang-yao:*` 与路由 `fang-yao` 同源、授权边界独立。
  CONTENT_FANG_YAO_READ: 'content:fang-yao:read',
  CONTENT_FANG_YAO_MANAGE: 'content:fang-yao:manage',
  // Pi 模块 9 个独立权限页（ADR-0078）：旧 content:pi:read|manage 两码退役，
  // 按功能拆为 9 组 :read/:manage（共 18 条）。命名 `content:pi-<x>:<act>` 与
  // 子页路由 pi/<x> 同源、授权边界独立。:read 打开子页，:manage 解锁该页写操作。
  CONTENT_PI_CHAT_READ: 'content:pi-chat:read',
  CONTENT_PI_CHAT_MANAGE: 'content:pi-chat:manage',
  CONTENT_PI_MEMORY_READ: 'content:pi-memory:read',
  CONTENT_PI_MEMORY_MANAGE: 'content:pi-memory:manage',
  CONTENT_PI_NOTES_READ: 'content:pi-notes:read',
  CONTENT_PI_NOTES_MANAGE: 'content:pi-notes:manage',
  CONTENT_PI_PROJECTS_READ: 'content:pi-projects:read',
  CONTENT_PI_PROJECTS_MANAGE: 'content:pi-projects:manage',
  CONTENT_PI_TASKS_READ: 'content:pi-tasks:read',
  CONTENT_PI_TASKS_MANAGE: 'content:pi-tasks:manage',
  CONTENT_PI_RULES_READ: 'content:pi-rules:read',
  CONTENT_PI_RULES_MANAGE: 'content:pi-rules:manage',
  CONTENT_PI_AUDIT_READ: 'content:pi-audit:read',
  CONTENT_PI_PENDING_READ: 'content:pi-pending:read',
  CONTENT_PI_PENDING_MANAGE: 'content:pi-pending:manage',
  CONTENT_PI_PROVIDERS_READ: 'content:pi-providers:read',
  CONTENT_PI_PROVIDERS_MANAGE: 'content:pi-providers:manage',
  CONTENT_PI_USAGE_READ: 'content:pi-usage:read',
  CONTENT_PI_USAGE_MANAGE: 'content:pi-usage:manage',
  // ADR-0096：第 10 个 Pi 页，agent 预设由超管配置，普通用户只读选用。
  CONTENT_PI_AGENTS_READ: 'content:pi-agents:read',
  CONTENT_PI_AGENTS_MANAGE: 'content:pi-agents:manage',
  // Device management + app version/rollout administration. Both boards live
  // under the operations group (`group_operations`, migration 0089) and are
  // admin-only: `:read` opens the board, `:manage` unlocks revoke/restore and
  // version/rollout writes.
  SYSTEM_DEVICE_READ: 'system:device:read',
  SYSTEM_DEVICE_MANAGE: 'system:device:manage',
  SYSTEM_APP_VERSION_READ: 'system:app-version:read',
  SYSTEM_APP_VERSION_MANAGE: 'system:app-version:manage',
  // App login-time log (ADR-0023, migration 0084). Records one row per device
  // per calendar day so the board can answer "which devices showed up in the
  // last week / three months / year", which `ext_user_devices.last_seen_at`
  // cannot (it keeps a single overwritten row per device).
  SYSTEM_LOGIN_LOG_READ: 'system:login-log:read',
  SYSTEM_LOGIN_LOG_MANAGE: 'system:login-log:manage',
  // App 消息通知（Announcements，migration 0086/0087）。`:read` 打开公告管理板，
  // `:manage` 解锁增删改/过期。治理类，挂在 group_operations（0089 从 group_account 迁出）。
  SYSTEM_ANNOUNCEMENT_READ: 'system:announcement:read',
  SYSTEM_ANNOUNCEMENT_MANAGE: 'system:announcement:manage',
  // App 关于页内容（migration 0145）。`:read` 打开管理页，`:manage` 解锁保存。
  // 治理类，挂在 group_operations，与 app-version / announcement 同族。
  SYSTEM_APP_ABOUT_READ: 'system:app-about:read',
  SYSTEM_APP_ABOUT_MANAGE: 'system:app-about:manage',
  // App 登录管理（migration 0150，ADR-0050）。`:read` 打开管理页读配置，
  // `:manage` 解锁保存。治理类，挂在 group_operations，与 app-about 同族。
  SYSTEM_APP_LOGIN_METHODS_READ: 'system:app-login-methods:read',
  SYSTEM_APP_LOGIN_METHODS_MANAGE: 'system:app-login-methods:manage',
  // 邮件设置（mail_settings，迁移 0154）。`:read` 打开「邮件设置」页读配置，
  // `:manage` 解锁保存。治理类，挂在 group_operations，与 app-about / login-methods 同族。
  SYSTEM_MAIL_SETTINGS_READ: 'system:mail-settings:read',
  SYSTEM_MAIL_SETTINGS_MANAGE: 'system:mail-settings:manage',
  // App 缓存控制面（migration 0152，方案第 5 节）。一个码管读控制项、保存与
  // 清空；治理类，挂在 group_operations，与 app-about / login-methods 同族。
  SYSTEM_CACHE_MANAGE: 'system:cache:manage',
  // App 搜索权限（Search Permission，migration 0088）。两个码是 App 能力权限，
  // 不是后台页面权限，因此不进 ext_menu；它们在 `ext_permission_nodes` 里以
  // `kind='code'` 节点存在（ADR-0038 自持权限树。旧代码的 `group_other` 兜底
  // 逻辑已退役，迁移 0127 把当时的承接页固化为普通行，此后可自由移动）。
  // 运营在「权限树」页把码挂到角色叶子即可开放搜索。
  APP_SEARCH_GLOBAL: 'app:search:global',
  APP_SEARCH_BOOK: 'app:search:book',
  // 名词解释查看（MingCi View Permission，G3 全局单开关 → 一个码）。App 能力权限，
  // 不进菜单/后台页面，作为 `ext_permission_nodes` 的 `kind='code'` 节点承接
  // （镜像 APP_SEARCH_* 的处置，ADR-0038 自持权限树）。
  APP_MINGCI_VIEW: 'app:mingci:view',
  // App 版本升级 / 运营公告（2026-10-16 起要求登录凭证，此前匿名）。与 APP_SEARCH_* /
  // APP_MINGCI_VIEW 同族：App 能力权限，不进 ext_menu，作为 `ext_permission_nodes`
  // 的 `kind='code'` 节点承接（无后台菜单行）。**差别在授权**：
  // search / mingci 由运营按需手工挂到角色，这两个**默认授予 editor 角色**（见 seed.ts）
  // —— App 每次启动都要查升级、拉公告，缺了它们刚装好的 App 就是残废的，
  // 而它用的内置凭证（SecurityConfig.getApiKey()）正是这个角色。
  APP_VERSION_READ: 'app:version:read',
  APP_ANNOUNCEMENT_READ: 'app:announcement:read',
  // Cloudflare 使用情况看板（migration 0123）。只读运维看板单码：一个码覆盖
  // D1 / R2 / Workers 三个分区，与 `SYSTEM_LOGIN_LOG_READ` 同族。挂在
  // group_operations（0089）的 `cloud_usage` 菜单行上，只授 super_admin。
  SYSTEM_CLOUD_USAGE_READ: 'system:cloud-usage:read',
  // 权限管理页（/admin/rbac，migration 0130）。App 能力控制不另设入口：
  // 权限管理单页内按终端归属分区（ADR-0039），PC 端与 App 端共用这一页，
  // 页面守卫沿用 SYSTEM_ROLE_MANAGE，这一个码只用于 App 端数据分区的服务端判定。
  // 只授 super_admin（走 `*` 通配），editor / readonly 不授予。
  SYSTEM_APP_CAPABILITY_MANAGE: 'system:app-capability:manage',
  WILDCARD: '*',
} as const;

/** A valid RBAC permission code, drawn from {@link PERMISSION_CODES}. */
export type PermissionCode =
  (typeof PERMISSION_CODES)[keyof typeof PERMISSION_CODES];

export const CHANNEL_STATUSES = {
  PUBLIC: 'public',
  HEADLESS: 'headless',
  OFFLINE: 'offline',
  PASSCODE: 'passcode',
} as const;

export const ONBOARDING_TYPES = {
  VALID_PUBLIC_BUCKET_URL: 1,
  PROTECTED_ADMIN_DASHBOARD: 2,
  CUSTOM_DOMAIN: 3,
  MEDIA_STORAGE: 4,
};

export const ITEM_STATUSES_STRINGS_DICT = {
  'published': STATUSES.PUBLISHED,
  'unpublished': STATUSES.UNPUBLISHED,
  'unlisted': STATUSES.UNLISTED,
};

export const ITEM_STATUSES_DICT = {
  [STATUSES.PUBLISHED]: {
    name: 'published',
    description: '<b>listed</b> on the web/rss/json feed, and <b>visible</b> via the direct web link.',
  },
  [STATUSES.UNPUBLISHED]: {
    name: 'unpublished',
    get description() {
      return '<b>not listed</b> on the web/rss/json feed, and <b>not visible</b> via the direct web link. ' +
        `An admin can still find it and edit on the <a href="${adminUrl("items/list", browserAdminPath())}">See all items</a> page.</li>`;
    },
  },
  [STATUSES.UNLISTED]: {
    name: 'unlisted',
    description: '<b>not listed</b> on the web/rss/json feed, but <b>visible</b> via the direct web link.'
  },
};

export const LANGUAGE_CODES_LIST = [
  {
    "name": "Afrikaans",
    "code": "af"
  },
  {
    "name": "Albanian",
    "code": "sq"
  },
  {
    "name": "Basque",
    "code": "eu"
  },
  {
    "name": "Belarusian",
    "code": "be"
  },
  {
    "name": "Bulgarian",
    "code": "bg"
  },
  {
    "name": "Catalan",
    "code": "ca"
  },
  {
    "name": "Chinese (Simplified)",
    "code": "zh-cn"
  },
  {
    "name": "Chinese (Traditional)",
    "code": "zh-tw"
  },
  {
    "name": "Croatian",
    "code": "hr"
  },
  {
    "name": "Czech",
    "code": "cs"
  },
  {
    "name": "Danish",
    "code": "da"
  },
  {
    "name": "Dutch",
    "code": "nl"
  },
  {
    "name": "Dutch (Belgium)",
    "code": "nl-be"
  },
  {
    "name": "Dutch (Netherlands)",
    "code": "nl-nl"
  },
  {
    "name": "English",
    "code": "en"
  },
  {
    "name": "English (Australia)",
    "code": "en-au"
  },
  {
    "name": "English (Belize)",
    "code": "en-bz"
  },
  {
    "name": "English (Canada)",
    "code": "en-ca"
  },
  {
    "name": "English (Ireland)",
    "code": "en-ie"
  },
  {
    "name": "English (Jamaica)",
    "code": "en-jm"
  },
  {
    "name": "English (New Zealand)",
    "code": "en-nz"
  },
  {
    "name": "English (Phillipines)",
    "code": "en-ph"
  },
  {
    "name": "English (South Africa)",
    "code": "en-za"
  },
  {
    "name": "English (Trinidad)",
    "code": "en-tt"
  },
  {
    "name": "English (United Kingdom)",
    "code": "en-gb"
  },
  {
    "name": "English (United States)",
    "code": "en-us"
  },
  {
    "name": "English (Zimbabwe)",
    "code": "en-zw"
  },
  {
    "name": "Estonian",
    "code": "et"
  },
  {
    "name": "Faeroese",
    "code": "fo"
  },
  {
    "name": "Finnish",
    "code": "fi"
  },
  {
    "name": "French",
    "code": "fr"
  },
  {
    "name": "French (Belgium)",
    "code": "fr-be"
  },
  {
    "name": "French (Canada)",
    "code": "fr-ca"
  },
  {
    "name": "French (France)",
    "code": "fr-fr"
  },
  {
    "name": "French (Luxembourg)",
    "code": "fr-lu"
  },
  {
    "name": "French (Monaco)",
    "code": "fr-mc"
  },
  {
    "name": "French (Switzerland)",
    "code": "fr-ch"
  },
  {
    "name": "Galician",
    "code": "gl"
  },
  {
    "name": "Gaelic",
    "code": "gd"
  },
  {
    "name": "German",
    "code": "de"
  },
  {
    "name": "German (Austria)",
    "code": "de-at"
  },
  {
    "name": "German (Germany)",
    "code": "de-de"
  },
  {
    "name": "German (Liechtenstein)",
    "code": "de-li"
  },
  {
    "name": "German (Luxembourg)",
    "code": "de-lu"
  },
  {
    "name": "German (Switzerland)",
    "code": "de-ch"
  },
  {
    "name": "Greek",
    "code": "el"
  },
  {
    "name": "Hawaiian",
    "code": "haw"
  },
  {
    "name": "Hungarian",
    "code": "hu"
  },
  {
    "name": "Icelandic",
    "code": "is"
  },
  {
    "name": "Indonesian",
    "code": "id"
  },
  {
    "name": "Irish",
    "code": "ga"
  },
  {
    "name": "Italian",
    "code": "it"
  },
  {
    "name": "Italian (Italy)",
    "code": "it-it"
  },
  {
    "name": "Italian (Switzerland)",
    "code": "it-ch"
  },
  {
    "name": "Japanese",
    "code": "ja"
  },
  {
    "name": "Korean",
    "code": "ko"
  },
  {
    "name": "Macedonian",
    "code": "mk"
  },
  {
    "name": "Norwegian",
    "code": "no"
  },
  {
    "name": "Polish",
    "code": "pl"
  },
  {
    "name": "Portuguese",
    "code": "pt"
  },
  {
    "name": "Portuguese (Brazil)",
    "code": "pt-br"
  },
  {
    "name": "Portuguese (Portugal)",
    "code": "pt-pt"
  },
  {
    "name": "Romanian",
    "code": "ro"
  },
  {
    "name": "Romanian (Moldova)",
    "code": "ro-mo"
  },
  {
    "name": "Romanian (Romania)",
    "code": "ro-ro"
  },
  {
    "name": "Russian",
    "code": "ru"
  },
  {
    "name": "Russian (Moldova)",
    "code": "ru-mo"
  },
  {
    "name": "Russian (Russia)",
    "code": "ru-ru"
  },
  {
    "name": "Serbian",
    "code": "sr"
  },
  {
    "name": "Slovak",
    "code": "sk"
  },
  {
    "name": "Slovenian",
    "code": "sl"
  },
  {
    "name": "Spanish",
    "code": "es"
  },
  {
    "name": "Spanish (Argentina)",
    "code": "es-ar"
  },
  {
    "name": "Spanish (Bolivia)",
    "code": "es-bo"
  },
  {
    "name": "Spanish (Chile)",
    "code": "es-cl"
  },
  {
    "name": "Spanish (Colombia)",
    "code": "es-co"
  },
  {
    "name": "Spanish (Costa Rica)",
    "code": "es-cr"
  },
  {
    "name": "Spanish (Dominican Republic)",
    "code": "es-do"
  },
  {
    "name": "Spanish (Ecuador)",
    "code": "es-ec"
  },
  {
    "name": "Spanish (El Salvador)",
    "code": "es-sv"
  },
  {
    "name": "Spanish (Guatemala)",
    "code": "es-gt"
  },
  {
    "name": "Spanish (Honduras)",
    "code": "es-hn"
  },
  {
    "name": "Spanish (Mexico)",
    "code": "es-mx"
  },
  {
    "name": "Spanish (Nicaragua)",
    "code": "es-ni"
  },
  {
    "name": "Spanish (Panama)",
    "code": "es-pa"
  },
  {
    "name": "Spanish (Paraguay)",
    "code": "es-py"
  },
  {
    "name": "Spanish (Peru)",
    "code": "es-pe"
  },
  {
    "name": "Spanish (Puerto Rico)",
    "code": "es-pr"
  },
  {
    "name": "Spanish (Spain)",
    "code": "es-es"
  },
  {
    "name": "Spanish (Uruguay)",
    "code": "es-uy"
  },
  {
    "name": "Spanish (Venezuela)",
    "code": "es-ve"
  },
  {
    "name": "Swedish",
    "code": "sv"
  },
  {
    "name": "Swedish (Finland)",
    "code": "sv-fi"
  },
  {
    "name": "Swedish (Sweden)",
    "code": "sv-se"
  },
  {
    "name": "Turkish",
    "code": "tr"
  },
  {
    "name": "Ukranian",
    "code": "uk"
  }
];

export const ITUNES_CATEGORIES_DICT = {
  'Arts': [
    'Books',
    'Design',
    'Fashion & Beauty',
    'Food',
    'Performing Arts',
    'Visual Arts'
  ],
  'Business': [
    'Careers',
    'Entrepreneurship',
    'Investing',
    'Management',
    'Marketing',
    'Non-Profit'
  ],
  'Comedy': [
    'Comedy Interviews',
    'Improv',
    'Stand-Up'
  ],
  'Education': [
    'Courses',
    'How To',
    'Language Learning',
    'Self-Improvement'
  ],
  'Fiction': [
    'Comedy Fiction',
    'Drama',
    'Science Fiction'
  ],
  'Government': [],
  'History': [],
  'Health & Fitness': [
    'Alternative Health',
    'Fitness',
    'Medicine',
    'Mental Health',
    'Nutrition',
    'Sexuality'
  ],
  'Kids & Family': [
    'Education for Kids',
    'Parenting',
    'Pets & Animals',
    'Stories for Kids'
  ],
  'Leisure': [
    'Animation & Manga',
    'Automotive',
    'Aviation',
    'Crafts',
    'Games',
    'Hobbies',
    'Home & Garden',
    'Video Games'
  ],
  'Music': [
    'Music Commentary',
    'Music History',
    'Music Interviews'
  ],
  'News': [
    'Business News',
    'Daily News',
    'Entertainment News',
    'News Commentary',
    'Politics',
    'Sports News',
    'Tech News'
  ],
  'Religion & Spirituality': [
    'Buddhism',
    'Christianity',
    'Hinduism',
    'Islam',
    'Judaism',
    'Religion',
    'Spirituality'
  ],
  'Science': [
    'Astronomy',
    'Chemistry',
    'Earth Sciences',
    'Life Sciences',
    'Mathematics',
    'Natural Sciences',
    'Nature',
    'Physics',
    'Social Sciences'
  ],
  'Society & Culture': [
    'Documentary',
    'Personal Journals',
    'Philosophy',
    'Places & Travel',
    'Relationships'
  ],
  'Sports': [
    'Baseball',
    'Basketball',
    'Cricket',
    'Fantasy Sports',
    'Football',
    'Golf',
    'Hockey',
    'Rugby',
    'Soccer',
    'Swimming',
    'Tennis',
    'Volleyball',
    'Wilderness',
    'Wrestling'
  ],
  'Technology': [],
  'True Crime': [],
  'TV & Film': [
    'After Shows',
    'Film History',
    'Film Interviews',
    'Film Reviews',
    'TV Reviews'
  ]
};

const Constants = {
};

export default Constants;
