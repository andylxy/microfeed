import {runWebhookScheduledMaintenance} from "@/server/webhooks/events";
import type {PiDb} from "@/server/pi/types";
import {scanDueRules} from "@/server/pi/scheduling";
import {createAgentPromptRunner, createExecutorRunner} from "@/server/pi/providers";
import {pruneNotifications, pruneRuleRuns} from "@/server/pi/store";
import {pruneActionLogs} from "@/server/pi/action-log";
import {expirePendingActions} from "@/server/pi/pending-actions";
import {randomShortUUID} from "@/shared/StringUtils";

/**
 * 有保留期的审计 / 日志表各留多久。
 *
 * `ext_content_audit` 与 `ext_rbac_audit` 不在这里——它们是只增不改的审计链
 * （架构测试禁止 `DELETE` / 改写），清理靠运维侧归档。
 */
export const LOG_RETENTION_DAYS = {
  /** API 访问日志（`ext_api_access_log`）：应用层只写不读，供人工审计。 */
  apiAccess: 90,
  /** App 登录日志（`ext_app_login_log`）：按设备 × 自然日累计。 */
  appLogin: 180,
  /**
   * 已吊销设备的残留行（`ext_user_devices`）：设备行随客户端换 id 线性增长，
   * 吊销且 90 天无心跳的行已无任何判定价值（isDeviceRevoked 只看 status）。
   * 未吊销的行不清理——设备面板还要展示活跃设备。审计链
   * （`ext_content_audit` / `ext_rbac_audit`）维持只增不删的既有不变量，
   * 不在这里清理。
   */
  revokedDevice: 90,
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 清理有保留期的审计 / 日志表，外加过期会话。
 *
 * 时间比较分两种写法，按列的格式稳定性选：
 * - `auth_session.expiresAt` 由 better-auth 写（ISO 8601，但框架版本变动可能换成
 *   `YYYY-MM-DD HH:MM:SS[.SSS]`），所以用 `unixepoch()` 把两边都解析成秒再比——
 *   字符串字典序在空格（`0x20`）与 `T`（`0x54`）之间分岔，格式一变就整片误删。
 * - `ext_app_login_log.login_at` / `ext_user_devices.last_seen_at` 是本项目写入且
 *   实测 100% ISO（113 / 115 行），字典序等价于时间序，保留直接比较以走索引。
 * - `ext_api_access_log.created_at_ms` 是毫秒数。
 */
export async function pruneRetainedLogs(
  db: D1Database,
  now: number = Date.now(),
): Promise<void> {
  const apiCutoff = now - LOG_RETENTION_DAYS.apiAccess * DAY_MS;
  const loginCutoff = new Date(
    now - LOG_RETENTION_DAYS.appLogin * DAY_MS,
  ).toISOString();
  const deviceCutoff = new Date(
    now - LOG_RETENTION_DAYS.revokedDevice * DAY_MS,
  ).toISOString();
  await db.batch([
    db.prepare(
      'DELETE FROM auth_session WHERE unixepoch("expiresAt") <= unixepoch(?)',
    ).bind(new Date(now).toISOString()),
    db.prepare(
      "DELETE FROM ext_api_access_log WHERE created_at_ms < ?",
    ).bind(apiCutoff),
    db.prepare(
      "DELETE FROM ext_app_login_log WHERE login_at < ?",
    ).bind(loginCutoff),
    // revoked 行数量少：`ext_user_devices_status (status)` 先收束，再按
    // last_seen_at 过滤（ISO 字符串字典序 = 时间序）。
    db.prepare(
      "DELETE FROM ext_user_devices " +
        "WHERE status = 'revoked' AND last_seen_at < ?",
    ).bind(deviceCutoff),
  ]);
}

/**
 * 每天 UTC 0 点**整**跑一次重活。
 *
 * 必须同时判时与分：cron 从每小时改成每分钟后，`getUTCHours() === 0` 在 UTC 0 点
 * 那一小时内会连续命中 60 次，5 类重活（pruneRetainedLogs 的 4 条 DELETE、
 * webhook 每日清理、pruneRuleRuns、pruneActionLogs、expirePendingActions）
 * 各多跑 59 遍，纯浪费 D1 写入配额。
 */
export function isDailyMaintenanceDue(scheduledTime: number): boolean {
  const at = new Date(scheduledTime);
  return at.getUTCHours() === 0 && at.getUTCMinutes() === 0;
}

/**
 * Cron 入口。
 *
 * 保留清理与 webhook 无关，必须**先跑**：此前的 `scheduled` 在没配 webhook 队列时
 * 直接 return，实例上其它表的清理永远不执行。
 */
export async function runScheduledMaintenance(
  runtimeEnv: Env,
  scheduledTime: number,
): Promise<void> {
  if (isDailyMaintenanceDue(scheduledTime)) {
    await pruneRetainedLogs(runtimeEnv.FEED_DB);
  }
  if (runtimeEnv.WEBHOOK_QUEUE) {
    await runWebhookScheduledMaintenance(runtimeEnv, scheduledTime);
  }
  // Pi 提醒规则（ADR-0077，分支 3/3）：每分钟扫到期规则；执行记录与通知裁剪跟每日重活同批。
  await runPiRuleMaintenance(runtimeEnv, scheduledTime);
}

/**
 * Pi 提醒规则扫描 + 审计/待确认/通知的每日清理。
 *
 * 复用既有 cron，不新增 DO alarm：每分钟一轮，规则最坏延迟 59 秒（ADR-0077 D2 已修订）。
 * 错过补跑只跑 1 次（`shouldRunMissed`），不追补历史触发点。
 * 无规则时 `dueRules` 返回 0 行，开销是一次走索引的点查。
 * 四件重活挂 `isDailyMaintenanceDue`（UTC 0 点整）：执行记录按每规则 200 + 全局 2000、
 * 审计留 2000、通知按账号留 500、过期的待确认动作置 failed（TTL 14 天）。
 */
async function runPiRuleMaintenance(
  runtimeEnv: Env,
  scheduledTime: number,
): Promise<void> {
  const db = runtimeEnv.FEED_DB as unknown as PiDb;
  // agent_prompt 规则在这里接上 AI（D7）：runner 按规则所属账号取启用的 provider，
  // 失败按 isRetryable 切下一家；未接时这类规则会记 failed——T06 起不再发生。
  // executor 规则（ADR-0089）同一入口接上有工具循环的执行器 runner：两者并列传参，
  // 各走各的分支，互不污染；无执行器规则时 executor runner 不被调用，行为与现状一致。
  await scanDueRules(
    db, new Date(scheduledTime), () => randomShortUUID(),
    createAgentPromptRunner(db, runtimeEnv),
    createExecutorRunner(db, runtimeEnv),
  );
  if (isDailyMaintenanceDue(scheduledTime)) {
    await pruneRuleRuns(db);
    await pruneNotifications(db);
    await pruneActionLogs(db);
    await expirePendingActions(db, new Date(scheduledTime));
  }
}
