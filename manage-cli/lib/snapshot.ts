import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import * as tar from "tar";

import {
  MICROFEED_OAUTH_CALLBACK_URL,
  MICROFEED_OAUTH_CLIENT_ID,
  OAUTH_SCOPES,
} from "../../src/shared/OAuth";
import {
  DROP_ADMIN_TYPEAHEAD_INDEX_SQL,
  ITEM_SEARCH_VIRTUAL_TABLE_PREFIXES,
} from "../../src/shared/ItemSearchSql";
import {repositoryRoot} from "./process";

export const SNAPSHOT_FORMAT = "microfeed-portable-snapshot";
export const SNAPSHOT_VERSION = 1;

export const SNAPSHOT_TABLES = {
  durable: [
    "channels",
    "items",
    "pages",
    "page_paths",
    "site_files",
    "settings",
    "api_keys",
    "auth_user",
    "auth_account",
    "passkey",
    "themes",
    "theme_drafts",
    "theme_state",
    // novel-cms extension tables (migrations 0023 and 0024). All of them hold
    // user-authored data - the genre list, the field-level audit trail, reader
    // reports, and pending content corrections - so a restored site must keep
    // them. They are additive and namespaced, so an upstream snapshot never
    // contains them.
    "ext_category",
    "ext_content_audit",
    "ext_content_report",
    "ext_content_correction",
    "ext_content_review",
    // RBAC (migrations 0028 and 0029). Roles, the permission catalogue, the
    // grants, the per-user security flags, and the device registry are operator
    // policy rather than session state: a restored site has to keep them, or it
    // comes back with nobody able to reach the dashboard. `auth_user` above is
    // their parent, so they travel together.
    "ext_roles",
    "ext_permissions",
    "ext_user_roles",
    "ext_role_permissions",
    "ext_user_security",
    "ext_user_devices",
    // 权限快照（migration 0162，ADR-0053）。内容是 ext_user_roles /
    // ext_role_permissions / ext_roles 的物化结果，理论可从上面三张表重算，
    // 但恢复流程没有重算步骤，漏了它会让恢复后的站点所有人进不了后台
    // （读侧查不到快照行即无权限）。所以整表随快照走。
    "ext_user_permissions",
    // 独立「书本信息」表（migration 0171，ADR-0058）。用户自建内容，恢复后的
    // 站点要保留；与既有 channels/items 书机制解耦，不依赖其它 ext_* 表。
    "book_info",
    // 独立「名词」表（migration 0177，ADR-0060）。用户自建内容，恢复后的站点
    // 要保留；与既有 items/channels 名词机制解耦，不依赖其它 ext_* 表。
    "ming_ci",
    // 独立「本草」表（migration 0180，ADR-0061）。用户自建内容，恢复后的站点要
    // 保留；与既有 items/channels 中药机制（tcm_kind='yao'）并行共存，不依赖
    // 其它 ext_* 表。
    "zhong_yao",
    // 独立「书本卷章」两表（migration 0182/0183，ADR-0062）。用户自建卷章目录
    // 与其正文，恢复后的站点要保留；与既有 items-卷章机制（tcm_kind='chapter'）
    // 并行共存，不依赖其它 ext_* 表。两表互相逻辑引用，须同批随快照走。
    "book_chapter",
    "book_chapter_body",
    // 独立「药材别名」表（migration 0183，ADR-0064）。用户自建内容，恢复后的站点
    // 要保留；与 App 端点 GetAliaZhongYao 的三源派生别名链路并行共存，不依赖
    // 其它 ext_* 表。
    "yao_alia",
    // 独立「方剂」两表（migration 0184，ADR-0065）。用户自建方剂目录与其组成，
    // 恢复后的站点要保留；与既有 items 方剂机制（legacy fangs 页 / tcm_kind）并行
    // 共存，不依赖其它 ext_* 表。两表互相逻辑引用（fang_yao_body.fang_yao_id →
    // fang_yao.id），须同批随快照走。
    "fang_yao",
    "fang_yao_body",
    // Signed-API credential + audit tables (migrations 0032 and 0034). The owner
    // map links each API key to its user and is credential identity data, so a
    // restored site must keep it or the keys come back orphaned. The access log
    // is a durable audit trail (no expiry, unlike the replay-nonce ledger in
    // `ext_rate_limit`) mirroring
    // the other ext_content_* audit tables above, so "who called what" survives
    // a snapshot boundary.
    "ext_api_key_owners",
    "ext_api_access_log",
    // Credential access log v2 (migration 0038) — same durable audit-trail
    // nature as ext_api_access_log above, keyed by login credential.
    "ext_api_access_log_v2",
    // mf_ key 哈希化（migration 0148）建表重造的临时名：RENAME 后该表名不存在，
    // 分类器扫迁移 DDL 时仍会遇到——与 ext_api_access_log_v2 同款处理。
    "api_keys_hashed",
    // NOTE: `microfeed_installation` is deliberately NOT listed here — it is
    // `targetSpecific` below (restore rewrites it per target), and listing it
    // twice makes `assertClassifiedTables` refuse the snapshot.
    // Login credentials (migration 0036). A credential *is* the login secret a
    // user was handed, so a restore that dropped them would silently break every
    // issued token; durable for the same reason as the API-key owner map.
    "ext_login_credentials",
    // Admin menu (migration 0041). The menu is data, not code: a restore that
    // dropped these rows would leave the dashboard with an empty sidebar.
    "ext_menu",
    // ⚠️ `ext_menu` 已随迁移 0168 删除（ADR-0057）：侧栏自 0133 起读
    // `ext_permission_nodes`，这张表此后零 SQL 读写，原先「丢了侧栏就空」的登记
    // 理由随 0133 失效。它**必须留在本清单里**，因为 `assertClassifiedTables` 会
    // 拒绝任何未登记的库内表，而建表（0041）到删表（0168）之间的中间版本快照
    // 里它仍存在——移除条目会让那些快照恢复时直接失败。恢复后侧栏由下面
    // `ext_permission_nodes` 提供，本表的行已在 0168 里随表一起消失。
    //
    // ext_menu_permissions was dropped by migration 0164: dead since the
    // permission tree went self-owned (0128) and menu visibility moved to
    // ext_menu.permission_code. The entry stays because the classifier scans
    // migration DDL and still meets the table name in that DROP statement —
    // same treatment as api_keys_hashed above.
    "ext_menu_permissions",
    // 自持权限树（migration 0128）。分组行、页面行与树上自建的行都是运营手工
    // 维护的数据——在树编辑器里改过的名字、父级、显隐——快照不带它们，恢复后
    // 树会退回种子形态。
    "ext_permission_nodes",
    // RBAC audit trail (migration 0054). The only record of who changed which
    // role or grant; a restore that dropped it would erase that history.
    "ext_rbac_audit",
    // TCM annotation markers (migrations 0068, 0069, 0071). The 13 marker
    // definitions — id, label, color, small_font, link_type — drive both the
    // PC web renderer (TcmMarkers) and the App GetTipsStyleConfig payload, so a
    // restored site must keep them or TCM tips lose their styling.
    "ext_annotation_markers",
    // 手工维护的中医别名表（migration 0075），已由 migration 0190 删除（ADR-0068）。
    // 条目必须留在本清单里，理由与上面的 ext_menu 相同：0075 到 0190 之间的
    // 中间版本快照仍带这张表；未登记的表会让 assertClassifiedTables 拒绝恢复，
    // 与 ext_menu_permissions 的处理方式一致。
    "ext_tcm_aliases",
    // App version floor (migration 0080). The single-row min_version_code / latest
    // version config read by GET /api/app/version and requireAppVersion is operator
    // policy: a restored site has to keep it or the upgrade gate resets to "no
    // forced upgrade".
    "ext_app_version",
    // App staged-rollout rules (migration 0081). device/user/percent/all force
    // upgrades are operator policy, not session state, so they travel with the
    // version floor above.
    "ext_app_rollout",
    // App login history (migration 0084). One row per device per day, no expiry — a
    // durable audit trail like ext_api_access_log above. Dropping it would erase the
    // "which days did this device appear" record the dashboard reads.
    "ext_app_login_log",
    // App announcements (migration 0086). Operator-authored push messages kept as soft
    // deletes (status=4) for audit; the content itself is data, so a restore must keep
    // both published and retired rows.
    "ext_app_announcement",
    // App about-page content (migration 0145). Operator-authored slot texts shown on
    // the mobile app's About screen; like announcements above, the rows are content —
    // a restored site must keep them or the About screen goes back to empty.
    "ext_app_about_info",
    // Book status designations (migrations 0142, 0143). Table dropped in 0194
    // (ADR-0072) but the name stays: historical snapshots made before 0194 still
    // contain the table, and removing the entry breaks their restore on two
    // hard checks (ADR-0068 precedent — same as ext_tcm_aliases / ext_menu).
    "ext_book_status",
    // ext_user_oauth 已随 ADR-0055 并入 auth_account（迁移 0165 删表）：QQ 绑定
    // 现在是 auth_account 的 providerId='qq' 行，随 durable 清单里的 auth_account
    // 一起快照，无需单独登记。
    // 独立「Pi 助手」一期四表（migration 0203/0204，ADR-0077）。会话元数据、
    // 事实、冲突评审、笔记都是用户自建内容：恢复后要保留，否则对话历史指针与
    // 记忆一起消失。transcript 本体在 Pi DO 自己的 SQLite，不在此清单；恢复后
    // `pi_session.last_operation_id` 与 DO meta 的 transcript_epoch 不一致时，
    // state.ts 会以 409 transcriptMissing 暴露（fail-open 守卫，不静默出错）。
    "pi_session",
    "pi_fact",
    "pi_fact_review",
    "pi_note",
    // 笔记项目（migration 0210，ADR-0085）：用户自建的分类，笔记经 project_key 引用；
    // 恢复后要保留，否则笔记归属全部落空。
    "pi_note_project",
    // 二期三表（migration 0205）。任务与提醒规则是用户自建内容，恢复后要保留；
    // 自动写审计（`pi_action_log`）与 ext_api_access_log 同性质——无过期的流水，
    // 「谁在什么时候让 agent 写了什么」必须跨快照边界存活，回滚也依赖它。
    // 同一迁移里另有四张表归 ephemeral，逐条理由见下方。
    "pi_task",
    "pi_rule",
    "pi_action_log",
  ],
  ephemeral: [
    "item_create_idempotency",
    // site_search_* / item_search_metadata 已随全文搜索退役（ADR-0051，迁移 0151），
    // 库中不再存在；旧快照恢复时 0151 的重放会 DROP 导入的残留行。
    // Materialised per-book chapter/word counts (migration 0103). Purely derived from
    // items: the read path recomputes any missing or stale row lazily, so nothing here
    // is worth carrying across a snapshot boundary.
    "ext_book_stats",
    // Reverse "which section cites which marker" index and its per-book dirty flag
    // (migration 0111). Same lazy-recompute shape as ext_book_stats above: rebuilt from
    // item bodies on first read, so a restore can drop it and let it self-heal.
    "ext_marker_citations",
    "ext_marker_citation_state",
    // 限流与一次性台账（migration 0166，ADR-0056）。整表都是运行态：计数器
    // 按窗口重置、台账按保留期过期，带上它们只会让恢复后的站点继承一批早已
    // 无效的计数。归 ephemeral 同时修掉了旧分类里「配额计数算 durable」那条
    // 与 d1-sync 的 RUNTIME_DRIFT 归类相冲突的登记。
    //
    // 0166 之前的五张表（0030 / 0037 / 0059 / 0147 / 0156）不登记：表已被
    // DROP，而 `buildRestoreFinalizationSql` 会为每个 ephemeral 表生成
    // `DELETE FROM`——登记一张不存在的表会让恢复直接 `no such table`。
    // 分类器只要求「库里存在的表都登记过」，不要求登记的条目都还在。
    "ext_rate_limit",
    "oauth_access_token",
    "oauth_refresh_token",
    "oauth_consent",
    "oauth_client",
    "oauth_connection",
    "auth_session",
    "auth_verification",
    "auth_rate_limit",
    "auth_password_setup",
    "theme_management_tokens",
    // Webhook endpoint secrets are encrypted with a deployment-specific key.
    // Endpoint configuration, delivery history, and the account-specific cost
    // guard therefore do not cross a snapshot boundary; operators recreate
    // endpoints and choose a budget on the restored site.
    "webhook_alerts",
    "webhook_budget_reservations",
    "webhook_daily_usage",
    "webhook_deliveries",
    "webhook_delivery_attempts",
    "webhook_endpoints",
    "webhook_events",
    "webhook_settings",
    "webhook_subscriptions",
    // Cloudflare usage-dashboard API token (migration 0124). AES-GCM ciphertext keyed
    // by the per-instance UPLOAD_SIGNING_KEY, which is generated locally and pushed at
    // deploy, so a different instance cannot decrypt it — the same deployment-specific-
    // key nature as the webhook secrets above. Operators re-save the token on the
    // restored site.
    "ext_cloud_usage_token",
    // 邮箱验证码（migration 0153）：每行带 `expires_at_ms` 且首次校验即消费，
    // 同一 `(email, purpose)` 只认最新未过期的一条 —— 不值得跨快照边界携带。
    "ext_email_otp",
    // Pi 助手里「恢复后应当作废」的四张表（migration 0205，ADR-0077）：
    // - `pi_rule_run`：执行记录，按「每规则 200 + 全局 2000」淘汰，纯历史；
    // - `pi_pending_action`：待人工确认的规则变更，带 14 天 TTL —— 恢复后早已过期的
    //   提议不该再被确认一次；
    // - `pi_usage_daily`：按 UTC 日累加的计数，与 webhook_daily_usage 同性质；
    // - `pi_notification`（migration 0211）：通知记录，每账号留 500 条，且每条指向
    //   一次具体执行的 `run_id`；`pi_rule_run` 归 ephemeral，恢复后这些通知只会变成
    //   「点开看不到来源」的死链，故同样不跨快照边界；
    // - `pi_ai_provider`（ADR-0082）：key 密文绑定本部署 `UPLOAD_SIGNING_KEY`，
    //   与 webhook_endpoints / ext_cloud_usage_token 同理 —— 跨部署恢复解不开密文，
    //   只带走配置会得到一堆「配了但连不上」的行，需在新站重新录入 key。
    "pi_rule_run",
    "pi_pending_action",
    "pi_usage_daily",
    "pi_notification",
    "pi_ai_provider",
  ],
  internal: ["_cf_KV", "d1_kv"],
  targetSpecific: ["microfeed_installation"],
} as const;

export type SnapshotTableCategory = keyof typeof SNAPSHOT_TABLES;

export interface SnapshotMigration {
  filename: string;
  sha256: string;
}

export interface SnapshotIndexDefinition {
  name: string;
  sql: string;
}

// 迁移里一条索引 DDL 的按序操作：create 携带可重放的建表语句，drop 只记名字。
export type SnapshotIndexOperation =
  | {kind: "create"; name: string; sql: string}
  | {kind: "drop"; name: string};

export interface SnapshotR2HttpMetadata {
  cacheControl?: string;
  cacheExpiry?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  contentLanguage?: string;
  contentType?: string;
}

export interface SnapshotR2Object {
  archivePath: string;
  customMetadata: Record<string, string>;
  etag: string | null;
  httpMetadata: SnapshotR2HttpMetadata;
  key: string;
  sha256: string;
  size: number;
  storageClass: string | null;
  uploaded: string | null;
}

export interface SnapshotManifest {
  createdAt: string;
  database: {
    data: {path: "database/data.sql"; sha256: string};
    migrations: SnapshotMigration[];
    rowCounts: Record<string, number>;
    schema: {path: "database/schema.sql"; sha256: string};
    tables: Record<SnapshotTableCategory, string[]>;
  };
  format: typeof SNAPSHOT_FORMAT;
  media: {
    objectCount: number;
    objects: SnapshotR2Object[];
    totalBytes: number;
  };
  source: {
    databaseName: string;
    deploymentEnvironment: "production";
    instanceName: string;
    projectName: string;
    r2BucketName: string;
  };
  version: typeof SNAPSHOT_VERSION;
}

export interface ExtractedSnapshot {
  directory: string;
  manifest: SnapshotManifest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requiredString(
  value: unknown,
  description: string,
): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid snapshot manifest: ${description} is missing.`);
  }
  return value;
}

function requiredSha256(value: unknown, description: string): string {
  const hash = requiredString(value, description);
  if (!/^[a-f0-9]{64}$/u.test(hash)) {
    throw new Error(
      `Invalid snapshot manifest: ${description} is not a SHA-256 hash.`,
    );
  }
  return hash;
}

function requiredNonNegativeInteger(
  value: unknown,
  description: string,
): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new Error(
      `Invalid snapshot manifest: ${description} must be a non-negative integer.`,
    );
  }
  return Number(value);
}

function optionalString(value: unknown, description: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requiredString(value, description);
}

function requiredIsoDate(value: unknown, description: string): string {
  const date = requiredString(value, description);
  if (Number.isNaN(Date.parse(date))) {
    throw new Error(`Invalid snapshot manifest: ${description} is not a date.`);
  }
  return date;
}

function optionalIsoDate(value: unknown, description: string): string | null {
  return value === null || value === undefined
    ? null
    : requiredIsoDate(value, description);
}

function stringRecord(
  value: unknown,
  description: string,
): Record<string, string> {
  if (!isRecord(value)) {
    throw new Error(`Invalid snapshot manifest: ${description} is invalid.`);
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") {
      throw new Error(
        `Invalid snapshot manifest: ${description}.${key} is not a string.`,
      );
    }
    result[key] = entry;
  }
  return result;
}

function stringArray(value: unknown, description: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new Error(`Invalid snapshot manifest: ${description} is invalid.`);
  }
  return [...value];
}

function parseHttpMetadata(value: unknown): SnapshotR2HttpMetadata {
  if (!isRecord(value)) {
    throw new Error("Invalid snapshot manifest: R2 HTTP metadata is invalid.");
  }
  const result: SnapshotR2HttpMetadata = {};
  for (const key of [
    "cacheControl",
    "cacheExpiry",
    "contentDisposition",
    "contentEncoding",
    "contentLanguage",
    "contentType",
  ] as const) {
    if (value[key] !== undefined) {
      result[key] = requiredString(value[key], `R2 HTTP metadata ${key}`);
    }
  }
  if (result.cacheExpiry !== undefined) {
    requiredIsoDate(result.cacheExpiry, "R2 HTTP metadata cacheExpiry");
  }
  return result;
}

function parseMigration(value: unknown, index: number): SnapshotMigration {
  if (!isRecord(value)) {
    throw new Error(`Invalid snapshot manifest: migration ${index} is invalid.`);
  }
  return {
    filename: requiredString(value.filename, `migration ${index} filename`),
    sha256: requiredSha256(value.sha256, `migration ${index} hash`),
  };
}

function parseObject(value: unknown, index: number): SnapshotR2Object {
  if (!isRecord(value)) {
    throw new Error(`Invalid snapshot manifest: R2 object ${index} is invalid.`);
  }
  const archivePath = requiredString(
    value.archivePath,
    `R2 object ${index} archive path`,
  );
  assertSafeArchivePath(archivePath);
  if (!/^media\/\d{8}$/u.test(archivePath)) {
    throw new Error(
      `Invalid snapshot manifest: unexpected R2 object path ${archivePath}.`,
    );
  }
  const storageClass = optionalString(
    value.storageClass,
    `R2 object ${index} storage class`,
  );
  if (storageClass !== null &&
      storageClass !== "Standard" && storageClass !== "InfrequentAccess") {
    throw new Error(
      `Invalid snapshot manifest: R2 object ${index} has an unsupported storage class.`,
    );
  }
  return {
    archivePath,
    customMetadata: stringRecord(
      value.customMetadata,
      `R2 object ${index} custom metadata`,
    ),
    etag: optionalString(value.etag, `R2 object ${index} ETag`),
    httpMetadata: parseHttpMetadata(value.httpMetadata),
    key: requiredString(value.key, `R2 object ${index} key`),
    sha256: requiredSha256(value.sha256, `R2 object ${index} hash`),
    size: requiredNonNegativeInteger(value.size, `R2 object ${index} size`),
    storageClass,
    uploaded: optionalIsoDate(value.uploaded, `R2 object ${index} upload time`),
  };
}

export function parseSnapshotManifest(value: unknown): SnapshotManifest {
  if (!isRecord(value)) {
    throw new Error("Invalid snapshot manifest.");
  }
  if (value.format !== SNAPSHOT_FORMAT || value.version !== SNAPSHOT_VERSION) {
    throw new Error(
      "Unsupported snapshot format or version. Upgrade this checkout if the archive was created by a newer microfeed release.",
    );
  }
  if (!isRecord(value.source) || !isRecord(value.database) ||
      !isRecord(value.media)) {
    throw new Error("Invalid snapshot manifest: required sections are missing.");
  }
  const database = value.database;
  if (!isRecord(database.schema) || !isRecord(database.data) ||
      !isRecord(database.tables) || !isRecord(database.rowCounts)) {
    throw new Error("Invalid snapshot manifest: database metadata is invalid.");
  }
  const databaseTables = database.tables;
  if (database.schema.path !== "database/schema.sql" ||
      database.data.path !== "database/data.sql") {
    throw new Error("Invalid snapshot manifest: database paths are invalid.");
  }
  const tables = Object.fromEntries(
    (Object.keys(SNAPSHOT_TABLES) as SnapshotTableCategory[]).map((category) => [
      category,
      stringArray(databaseTables[category], `${category} table list`),
    ]),
  ) as Record<SnapshotTableCategory, string[]>;
  assertClassifiedTables(Object.values(tables).flat(), tables);
  const rowCounts: Record<string, number> = {};
  for (const [table, count] of Object.entries(database.rowCounts)) {
    rowCounts[table] = requiredNonNegativeInteger(count, `${table} row count`);
  }
  const expectedRowCountTables = [...tables.durable].sort();
  const actualRowCountTables = Object.keys(rowCounts).sort();
  if (JSON.stringify(actualRowCountTables) !== JSON.stringify(expectedRowCountTables)) {
    throw new Error(
      "Invalid snapshot manifest: durable row counts do not match the durable table list.",
    );
  }
  if (!Array.isArray(database.migrations) || !Array.isArray(value.media.objects)) {
    throw new Error("Invalid snapshot manifest: database migrations or media objects are invalid.");
  }
  const objects = value.media.objects.map(parseObject);
  const objectCount = requiredNonNegativeInteger(
    value.media.objectCount,
    "R2 object count",
  );
  const totalBytes = requiredNonNegativeInteger(
    value.media.totalBytes,
    "R2 total bytes",
  );
  if (objectCount !== objects.length ||
      totalBytes !== objects.reduce((sum, object) => sum + object.size, 0)) {
    throw new Error("Invalid snapshot manifest: R2 totals do not match its objects.");
  }
  const archivePaths = new Set(objects.map(({archivePath}) => archivePath));
  if (archivePaths.size !== objects.length) {
    throw new Error("Invalid snapshot manifest: duplicate R2 archive paths.");
  }
  const objectKeys = new Set(objects.map(({key}) => key));
  if (objectKeys.size !== objects.length) {
    throw new Error("Invalid snapshot manifest: duplicate R2 object keys.");
  }
  return {
    createdAt: requiredIsoDate(value.createdAt, "creation time"),
    database: {
      data: {
        path: "database/data.sql",
        sha256: requiredSha256(database.data.sha256, "data SQL hash"),
      },
      migrations: database.migrations.map(parseMigration),
      rowCounts,
      schema: {
        path: "database/schema.sql",
        sha256: requiredSha256(database.schema.sha256, "schema SQL hash"),
      },
      tables,
    },
    format: SNAPSHOT_FORMAT,
    media: {objectCount, objects, totalBytes},
    source: {
      databaseName: requiredString(value.source.databaseName, "source database"),
      deploymentEnvironment: value.source.deploymentEnvironment === "production"
        ? "production"
        : (() => {
            throw new Error("Snapshots can only contain production data.");
          })(),
      instanceName: requiredString(value.source.instanceName, "source instance"),
      projectName: requiredString(value.source.projectName, "source project"),
      r2BucketName: requiredString(value.source.r2BucketName, "source R2 bucket"),
    },
    version: SNAPSHOT_VERSION,
  };
}

export async function sha256File(filename: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export async function repositoryMigrations(
  migrationsDirectory = path.join(repositoryRoot, "migrations"),
): Promise<SnapshotMigration[]> {
  const filenames = (await readdir(migrationsDirectory))
    .filter((filename) => filename.endsWith(".sql"))
    .sort((left, right) => left.localeCompare(right));
  if (filenames.length === 0) {
    throw new Error("No D1 migration files were found in this checkout.");
  }
  return Promise.all(filenames.map(async (filename) => ({
    filename,
    sha256: await sha256File(path.join(migrationsDirectory, filename)),
  })));
}

export function validateAppliedMigrationPrefix(
  appliedFilenames: readonly string[],
  migrations: readonly SnapshotMigration[],
): SnapshotMigration[] {
  if (appliedFilenames.length > migrations.length) {
    throw new Error(
      "The database contains migrations newer than this checkout. Use a newer checkout before creating or restoring a snapshot.",
    );
  }
  for (const [index, filename] of appliedFilenames.entries()) {
    if (migrations[index]?.filename !== filename) {
      throw new Error(
        `The D1 migration ledger diverges at position ${index + 1}: ` +
          `expected ${migrations[index]?.filename ?? "no migration"}, found ${filename}.`,
      );
    }
  }
  return migrations.slice(0, appliedFilenames.length);
}

export function validateSnapshotMigrations(
  snapshot: readonly SnapshotMigration[],
  current: readonly SnapshotMigration[],
): {pending: SnapshotMigration[]} {
  if (snapshot.length > current.length) {
    throw new Error(
      "This snapshot is newer than the current checkout. Use a newer checkout before restoring it.",
    );
  }
  for (const [index, migration] of snapshot.entries()) {
    const expected = current[index];
    if (!expected) {
      throw new Error("This snapshot is newer than the current checkout.");
    }
    if (migration.filename !== expected.filename) {
      throw new Error(
        `Snapshot migration history diverges at position ${index + 1}: ` +
          `expected ${expected.filename}, found ${migration.filename}.`,
      );
    }
    if (migration.sha256 !== expected.sha256) {
      throw new Error(
        `Released migration ${migration.filename} was edited. Restore requires an exact historical SHA-256 match.`,
      );
    }
  }
  return {pending: current.slice(snapshot.length)};
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: "'" | '"' | "`" | "]" | null = null;
  let blockComment = false;
  let lineComment = false;
  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index]!;
    const next = sql[index + 1];
    if (lineComment) {
      if (character === "\n") {
        lineComment = false;
        current += character;
      }
      continue;
    }
    if (blockComment) {
      if (character === "*" && next === "/") {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      current += character;
      if (character === quote) {
        if (next === quote && quote !== "]") {
          current += next;
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (character === "-" && next === "-") {
      lineComment = true;
      index += 1;
      continue;
    }
    if (character === "/" && next === "*") {
      blockComment = true;
      index += 1;
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      current += character;
      continue;
    }
    if (character === "[") {
      quote = "]";
      current += character;
      continue;
    }
    if (character === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
      continue;
    }
    current += character;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

function indexName(statement: string): string | null {
  const prefix = statement.match(
    /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?/iu,
  );
  if (!prefix) return null;
  return quotedIdentifier(statement.slice(prefix[0].length));
}

function droppedIndexName(statement: string): string | null {
  const prefix = statement.match(/^DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?/iu);
  if (!prefix) return null;
  return quotedIdentifier(statement.slice(prefix[0].length));
}

// 引号包裹或裸标识符的索引名解析，CREATE 与 DROP 两条语句共用。
function quotedIdentifier(remaining: string): string | null {
  const marker = remaining[0];
  if (marker === '"' || marker === "`" || marker === "[") {
    const closing = marker === "[" ? "]" : marker;
    let name = "";
    for (let index = 1; index < remaining.length; index += 1) {
      const character = remaining[index]!;
      if (character === closing) {
        if (remaining[index + 1] === closing && marker !== "[") {
          name += closing;
          index += 1;
          continue;
        }
        return name;
      }
      name += character;
    }
    return null;
  }
  return remaining.match(/^[^\s(]+/u)?.[0] ?? null;
}

// 迁移内按语句顺序的索引操作。同一份迁移里既 DROP 又重建同名索引（0102 加宽
// items_updated_at、0022 重建 webhook_events_created）时，只有保留语句顺序才能算出
// 最终仍在——先建后删与先删后建结果相反，分成两份列表会丢掉这个先后。
export function migrationIndexOperations(
  sql: string,
): SnapshotIndexOperation[] {
  return splitSqlStatements(sql).flatMap(
    (statement): SnapshotIndexOperation[] => {
      const created = indexName(statement);
      if (created) return [{kind: "create", name: created, sql: `${statement};`}];
      const dropped = droppedIndexName(statement);
      if (dropped) return [{kind: "drop", name: dropped}];
      return [];
    },
  );
}

export function migrationIndexDefinitions(sql: string): SnapshotIndexDefinition[] {
  return migrationIndexOperations(sql).flatMap((operation) =>
    operation.kind === "create"
      ? [{name: operation.name, sql: operation.sql}]
      : [],
  );
}

export function assertClassifiedTables(
  tables: readonly string[],
  classification: Record<SnapshotTableCategory, readonly string[]> =
    SNAPSHOT_TABLES,
): void {
  const assigned = new Map<string, SnapshotTableCategory>();
  for (const category of Object.keys(classification) as SnapshotTableCategory[]) {
    for (const table of classification[category]) {
      if (assigned.has(table)) {
        throw new Error(`Snapshot table ${table} has more than one classification.`);
      }
      assigned.set(table, category);
    }
  }
  const unknown = tables.filter((table) => !assigned.has(table)).sort();
  if (unknown.length > 0) {
    throw new Error(
      "Snapshot creation refused unclassified application tables: " +
        `${unknown.join(", ")}. Add every table to SNAPSHOT_TABLES.`,
    );
  }
}

export function applicationTablesFromSqlite(tables: readonly string[]): string[] {
  const internalTables = new Set<string>(SNAPSHOT_TABLES.internal);
  return tables.filter((table) =>
    table !== "d1_migrations" &&
    !table.startsWith("sqlite_") &&
    !table.startsWith("_cf_") &&
    !internalTables.has(table) &&
    !ITEM_SEARCH_VIRTUAL_TABLE_PREFIXES.some((prefix) =>
      table === prefix || table.startsWith(`${prefix}_`)
    )
  ).sort((left, right) => left.localeCompare(right));
}

export function assertSafeArchivePath(entryPath: string): void {
  const normalized = path.posix.normalize(entryPath.replaceAll("\\", "/"));
  if (
    !entryPath ||
    normalized !== entryPath ||
    normalized.startsWith("../") ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:/u.test(normalized)
  ) {
    throw new Error(`Unsafe path in snapshot archive: ${entryPath || "<empty>"}.`);
  }
  if (
    normalized !== "manifest.json" &&
    normalized !== "database" &&
    normalized !== "database/schema.sql" &&
    normalized !== "database/data.sql" &&
    normalized !== "media" &&
    !/^media\/\d{8}$/u.test(normalized)
  ) {
    throw new Error(`Unexpected path in snapshot archive: ${entryPath}.`);
  }
}

export async function createSnapshotArchive(
  directory: string,
  output: string,
): Promise<void> {
  await mkdir(path.dirname(path.resolve(output)), {recursive: true});
  await tar.create({
    cwd: directory,
    file: output,
    gzip: true,
    portable: true,
    prefix: "",
  }, ["manifest.json", "database", "media"]);
  await chmod(output, 0o600);
}

export async function extractSnapshotArchive(
  archive: string,
  directory: string,
): Promise<ExtractedSnapshot> {
  await mkdir(directory, {recursive: true});
  const extractedPaths = new Set<string>();
  await tar.extract({
    cwd: directory,
    file: archive,
    preservePaths: false,
    strict: true,
    filter: (entryPath, entry) => {
      const normalizedEntryPath = entryPath.replace(/\/$/u, "");
      assertSafeArchivePath(normalizedEntryPath);
      if (extractedPaths.has(normalizedEntryPath)) {
        throw new Error(`Duplicate path in snapshot archive: ${normalizedEntryPath}.`);
      }
      extractedPaths.add(normalizedEntryPath);
      const isRegularEntry = "type" in entry
        ? entry.type === "File" || entry.type === "Directory"
        : entry.isFile() || entry.isDirectory();
      if (!isRegularEntry) {
        throw new Error("Unsupported non-file entry in snapshot archive.");
      }
      return true;
    },
  });
  const manifestPath = path.join(directory, "manifest.json");
  const manifestStat = await lstat(manifestPath);
  if (!manifestStat.isFile()) {
    throw new Error("Snapshot manifest is not a regular file.");
  }
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  } catch (error) {
    throw new Error(
      `Snapshot manifest is not valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const manifest = parseSnapshotManifest(rawManifest);
  await verifySnapshotPayload(directory, manifest);
  return {directory, manifest};
}

export async function verifySnapshotPayload(
  directory: string,
  manifest: SnapshotManifest,
): Promise<void> {
  const files = [
    {path: manifest.database.schema.path, sha256: manifest.database.schema.sha256},
    {path: manifest.database.data.path, sha256: manifest.database.data.sha256},
    ...manifest.media.objects.map((object) => ({
      path: object.archivePath,
      sha256: object.sha256,
    })),
  ];
  for (const file of files) {
    const filename = path.join(directory, ...file.path.split("/"));
    const stat = await lstat(filename).catch(() => null);
    if (!stat?.isFile()) {
      throw new Error(`Snapshot payload is missing ${file.path}.`);
    }
    const actual = await sha256File(filename);
    if (actual !== file.sha256) {
      throw new Error(`Snapshot checksum failed for ${file.path}.`);
    }
  }
  for (const object of manifest.media.objects) {
    const stat = await lstat(
      path.join(directory, ...object.archivePath.split("/")),
    );
    if (stat.size !== object.size) {
      throw new Error(`Snapshot size check failed for ${object.archivePath}.`);
    }
  }
}

export async function writeSnapshotManifest(
  directory: string,
  manifest: SnapshotManifest,
): Promise<void> {
  await writeFile(
    path.join(directory, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    {encoding: "utf8", mode: 0o600},
  );
}

function sqlIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function unwrapD1Export(sql: string): string {
  return sql.split(/\r?\n/u).filter((line) => {
    const normalized = line.trim();
    return !/^(?:BEGIN\s+TRANSACTION|COMMIT);?$/iu.test(normalized) &&
      !/^PRAGMA\s+foreign_keys\s*=\s*(?:ON|OFF);?$/iu.test(normalized);
  }).join("\n").trim();
}

export function buildRestoreSql(input: {
  currentApplicationTables: readonly string[];
  dataSql: string;
  schemaSql: string;
  snapshotApplicationTables: readonly string[];
}): string {
  const tablesToDrop = [...new Set([
    ...input.currentApplicationTables,
    ...input.snapshotApplicationTables,
    "d1_migrations",
  ])].sort((left, right) => right.localeCompare(left));
  return [
    // D1 and Wrangler wrap SQL-file imports in a managed transaction. Explicit
    // transaction statements are rejected by remote D1 imports.
    "PRAGMA defer_foreign_keys=TRUE;",
    ...tablesToDrop.map((table) => `DROP TABLE IF EXISTS ${sqlIdentifier(table)};`),
    unwrapD1Export(input.schemaSql),
    // 派生索引 ext_admin_typeahead 不进快照，但挂在主表 items 上的三个同步触发器会随
    // schema 一起还原，而 SQLite 在 CREATE TRIGGER 阶段不校验它引用的表：留下它们会让
    // 紧随其后的 data 导入在写 items 时报 no such table（本地实测）。故必须在 data 导入
    // 之前清掉；索引由 prepareItemSearch 在还原流程里随后重建。
    DROP_ADMIN_TYPEAHEAD_INDEX_SQL,
    unwrapD1Export(input.dataSql),
    "",
  ].join("\n");
}

export function buildRestoreFinalizationSql(instanceId: string): string {
  const officialScopes = JSON.stringify(Object.values(OAUTH_SCOPES));
  return [
    ...SNAPSHOT_TABLES.ephemeral.map((table) =>
      `DELETE FROM ${sqlIdentifier(table)};`
    ),
    `INSERT INTO ${sqlIdentifier("oauth_client")} (` +
      `${sqlIdentifier("id")}, ${sqlIdentifier("clientId")}, ` +
      `${sqlIdentifier("disabled")}, ${sqlIdentifier("skipConsent")}, ` +
      `${sqlIdentifier("scopes")}, ${sqlIdentifier("createdAt")}, ` +
      `${sqlIdentifier("updatedAt")}, ${sqlIdentifier("name")}, ` +
      `${sqlIdentifier("redirectUris")}, ` +
      `${sqlIdentifier("tokenEndpointAuthMethod")}, ` +
      `${sqlIdentifier("grantTypes")}, ${sqlIdentifier("responseTypes")}, ` +
      `${sqlIdentifier("public")}, ${sqlIdentifier("type")}, ` +
      `${sqlIdentifier("requirePKCE")}) VALUES (` +
      `${sqlString(MICROFEED_OAUTH_CLIENT_ID)}, ` +
      `${sqlString(MICROFEED_OAUTH_CLIENT_ID)}, 0, 0, ` +
      `${sqlString(officialScopes)}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ` +
      `${sqlString("microfeed CLI")}, ` +
      `${sqlString(JSON.stringify([MICROFEED_OAUTH_CALLBACK_URL]))}, ` +
      `${sqlString("none")}, ` +
      `${sqlString(JSON.stringify(["authorization_code", "refresh_token"]))}, ` +
      `${sqlString(JSON.stringify(["code"]))}, 1, ${sqlString("native")}, 1);`,
    `DELETE FROM ${sqlIdentifier("microfeed_installation")};`,
    `INSERT INTO ${sqlIdentifier("microfeed_installation")} ` +
      `(${sqlIdentifier("id")}, ${sqlIdentifier("instanceId")}) VALUES ` +
      `('installation', ${sqlString(instanceId)});`,
    `UPDATE ${sqlIdentifier("settings")} SET ${sqlIdentifier("data")} = ` +
      `json_set(COALESCE(${sqlIdentifier("data")}, '{}'), ` +
      "'$.publicBucketUrl', '/media/') " +
      `WHERE ${sqlIdentifier("category")} = 'webGlobalSettings';`,
    "",
  ].join("\n");
}
