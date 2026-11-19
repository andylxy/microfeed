/**
 * Verifies the top-level layout of `src/server/`.
 *
 * `src/server/` held 23 top-level items (18 directories + 5 files) before the
 * 2026-10-12 reorganisation. Four of those directories were named after a
 * single feature (`app-version/`, `app-announcement/`, `app-mingci-permission/`,
 * `app-search-permission/`), which mixed feature-specific siblings in with the
 * shared `cache/`, `auth/`, `api/` layers. The reorganisation moved the four
 * `app-*` features under `src/server/app/{announcement,permission,version}/`
 * and moved `tcm/app-cache.ts` into `cache/app-cache.ts`, leaving 20 items
 * (15 directories + 5 files).
 *
 * Rule enforced:
 *   Any new top-level entry under `src/server/` must be added to the whitelist
 *   in this script. The whitelist is the human-owned record of what belongs at
 *   the top level; a silent addition means a new feature landed outside the
 *   agreed structure.
 *
 * Run with `yarn layout:check`. It exits non-zero when any rule is violated.
 */
import {readdirSync, statSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {report, finish} from "./gate-utils";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const serverRoot = path.join(repositoryRoot, "src", "server");

const WHITELIST = new Set([
  // Domain directories.
  "admin",
  "api",
  "app",
  "auth",
  // 独立「书本信息」模块（ADR-0058）：自持 `book_info` 表的纯读写层 + handler，
  // 与既有 channels/items 书机制完全解耦。2026-11-03 新增，与 `mail`/`cloud-usage`
  // 先例同为特性目录。
  "book-info",
  // 独立「名词」模块（ADR-0060）：自持 `ming_ci` 表的纯读写层 + handler，
  // 与既有 items/channels 名词机制并行共存、不迁移（决策 2）。2026-11-04 新增，
  // 与 `book-info` 先例同为特性目录。
  "ming-ci",
  "cache",
  // 前台内容引擎只读层（ADR-0066）：七个模块把 book_info / book_chapter /
  // book_chapter_body / fang_yao / zhong_yao / ming_ci 的取数收成前台专用出口，
  // 与既有 feed 链路并行共存、不迁移。2026-11-07 新增，与 `book-info` 先例同为
  // 特性目录；登记白名单只说明目录归属，不代表它可以读旧表。
  "catalog",
  // 独立「本草」模块（ADR-0061）：自持 `zhong_yao` 表的纯读写层 + handler，
  // 与既有 items/channels 中药机制（tcm_kind='yao'）并行共存、不迁移（决策 2）。
  // 2026-11-05 新增，与 `book-info`/`ming-ci` 先例同为特性目录。
  "zhong-yao",
  // 独立「书本卷章」模块（ADR-0062）：自持 `book_chapter`/`book_chapter_body`
  // 两表的纯读写层 + handler，与既有 items 卷章机制（tcm_kind='chapter'）并行
  // 共存、不迁移（决策 1）。2026-11-04 新增，与 `book-info`/`ming-ci` 先例同为特性目录。
  "book-chapter",
  // 独立「药材别名」模块（ADR-0064）：自持 `yao_alia` 表的纯读写层 + handler，
  // 与 App 三源派生别名链路（items 口袋字段 / GetAliaZhongYao）并行共存、不迁移
  // （决策 1/2）。2026-11-05 新增，与 `book-info`/`ming-ci`/
  // `zhong-yao` 先例同为特性目录。
  "yao-alia",
  // 独立「方剂」模块（ADR-0065）：自持 `fang_yao`/`fang_yao_body` 两表的纯读写层
  // + handler，与既有 items 方剂机制（legacy fangs 页 / tcm_kind）并行共存、不迁移
  // （决策 1）。2026-11-05 新增，与 `book-info`/`ming-ci`/`zhong-yao`/`book-chapter`/
  // `yao-alia` 先例同为特性目录。
  "fang-yao",
  // Cloudflare 使用情况看板（D1 / R2 / Workers 只读转发）的限额常量、R2 操作分级、
  // Token 密文存取与官方接口客户端。2026-10-18 新增，与 `webhooks` 先例同为特性目录。
  "cloud-usage",
  "feed",
  "items",
  // 邮件：发信通道（Resend 调用）、邮件模板渲染与 `mail_settings` 配置读写。
  // 2026-10-29 新增（邮箱 + 验证码注册），与 `cloud-usage` 先例同为特性目录。
  "mail",
  "media",
  "openapi",
  // 独立「Pi 助手」模块（ADR-0077）：自持 `pi_*` D1 表的纯读写层 + handler，
  // 外加 PiAssistant Durable Object 运行层（transcript 在 DO 自有 SQLite）。
  // 2026-11-17 新增，与 `book-info`/`zhong-yao` 先例同为特性目录。
  "pi",
  "pages",
  "rbac",
  // 限流：ext_rate_limit 常备槽位与窗口/单次/裁剪逻辑（0167 限流表合并），2026-11-02 补登。
  // 该目录在 0167 提交时即已入仓，白名单此前漏登，属既有缺口，非本次改动引入。
  "rate-limit",
  "site-files",
  "tcm",
  "themes",
  "webhooks",
  // Top-level files.
  "admin-routes.ts",
  "http.ts",
  "installation-identity.ts",
  "maintenance.ts",
  "mutation.ts",
  // 全局安全响应头（ADR-0047 D2 / F2）：middleware 导出层的单一包裹点，
  // 与 http.ts 同属跨域响应助手，2026-10-24 新增。
  "security-headers.ts",
  // 全局诊断日志开关（DEBUG=1，见 wrangler vars）：server 层任意模块可 import，
  // 属跨域基础设施助手，与 http.ts / security-headers.ts 同类。
  "debug.ts",
]);

const entries = readdirSync(serverRoot);

for (const entry of entries) {
  if (WHITELIST.has(entry)) continue;
  const absolute = path.join(serverRoot, entry);
  const kind = statSync(absolute).isDirectory() ? "directory" : "file";
  report(
    `src/server/${entry}`,
    "LAYOUT-001",
    `top-level ${kind} is not in the whitelist; add it to scripts/check-server-layout.ts`,
  );
}

finish("layout");

console.log(`OK: ${entries.length} top-level entries under src/server/, all whitelisted.`);
