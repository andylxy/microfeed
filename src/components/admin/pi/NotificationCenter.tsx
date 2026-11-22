/**
 * 通知中心弹窗（参照 talorys `NotificationCenter` 的交互形制）。
 *
 * 交互形制：
 * - 左侧图标按 `kind` 区分提醒 / 摘要 / AI 结果；失败统一换成告警图标并加红标
 * - 未读条目整行高亮，点击整条标记已读（乐观更新，失败回滚）
 * - hover 出删除按钮（物理删，二次确认省掉：单条通知无不可恢复的连带数据）
 * - 顶部「全部已读」，条目正文用后台统一 Markdown 预览（bare 变体）
 * - 底部「加载更多」走 `before=<created_at>,<id>` keyset 游标
 *
 * 未读数由父组件（铃铛）持有：弹窗内每标记一条都要回调，否则铃铛角标会停在旧值。
 * 写操作（已读 / 删除）要 `CONTENT_PI_RULES_MANAGE`，只读账号拿到 `canManage=false`，
 * 三个入口整体隐藏。
 */

import {useCallback, useEffect, useState} from "react";

import {AlertTriangle, Bell, BellOff, CalendarClock, CheckCheck, Sparkles, Trash2} from "lucide-react";

import {formatAdminDbDateTime} from "@/client/admin-date-format";
import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import AdminMarkdownPreview from "@/components/admin/shared/AdminMarkdownPreview";
import {Button} from "@/components/ui/button";
import {ADMIN_URLS} from "@/shared/StringUtils";
import {parseDigestNotification} from "@/shared/Pi";
import type {PiNotification, PiRuleKind} from "@/shared/Pi";
import DigestNotificationBody from "./DigestNotificationBody";

interface NotificationsPage {
  entries: PiNotification[];
  unread: number;
  hasMore: boolean;
  /** 仅 GET 列表返回；两个写端点只回 `unread`。 */
  canManage?: boolean;
}

/**
 * 规则类型 → 图标与无障碍标签。
 *
 * 三种 kind 的通知在同一个列表里混排，不给图标就只能读标题猜是提醒还是 AI 结果。
 * 标签复用 `pi.rules.kind*`（规则表单下拉用的同一套叫法），不另起一份文案。
 * 失败不看 kind，一律换告警图标 + 红标（见渲染处的 `failed` 分支）。
 */
const KIND_GLYPH: Record<PiRuleKind, {icon: typeof Bell; labelKey: string}> = {
  reminder: {icon: Bell, labelKey: "pi.rules.kindReminder"},
  digest: {icon: CalendarClock, labelKey: "pi.rules.kindDigest"},
  agent_prompt: {icon: Sparkles, labelKey: "pi.rules.kindAgentPrompt"},
  executor: {icon: CheckCheck, labelKey: "pi.rules.kindExecutor"},
};

export default function NotificationCenter({
  open,
  onOpenChange,
  onUnreadChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUnreadChange: (unread: number) => void;
}) {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiNotification[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  /**
   * 未读数只认服务端：列表一次只拉 50 条，拿「已加载页里的未读条数」当角标，
   * 未读 500 条时会显示成 49。三个写端点都回 `unread`（全量 COUNT），回来后直接覆盖。
   */
  const [unread, setUnread] = useState(0);
  /** 写权限；列表未回来前按 false 渲染，避免给只读账号闪出可点的删除按钮。 */
  const [canManage, setCanManage] = useState(false);

  const applyUnread = useCallback((value: number) => {
    setUnread(value);
    onUnreadChange(value);
  }, [onUnreadChange]);

  const apply = useCallback((page: NotificationsPage, append: boolean) => {
    setEntries((current) => (append ? [...current, ...page.entries] : page.entries));
    setHasMore(page.hasMore);
    applyUnread(page.unread);
    if (page.canManage !== undefined) setCanManage(page.canManage);
  }, [applyUnread]);

  const load = useCallback(async (before?: string) => {
    setLoading(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNotifications({before}), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      apply(await res.json() as NotificationsPage, before !== undefined);
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setLoading(false);
    }
  }, [apply, t]);

  // 打开即重取：关闭期间 cron 可能已产生新通知，打开时必须是服务端的当前态。
  useEffect(() => {
    if (!open) return;
    setEntries([]);
    setHasMore(false);
    void load();
  }, [open, load]);

  const last = entries[entries.length - 1];

  const markRead = useCallback(async (entry: PiNotification) => {
    if (entry.readAt || !canManage) return;
    const now = new Date().toISOString();
    setEntries((current) => current.map((item) => (
      item.id === entry.id ? {...item, readAt: now} : item
    )));
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNotificationRead(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({id: entry.id}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json() as {unread: number};
      applyUnread(payload.unread);
    } catch {
      // 失败回滚成未读：否则界面显示已读、服务端仍计未读，角标永远对不上。
      setEntries((current) => current.map((item) => (
        item.id === entry.id ? {...item, readAt: null} : item
      )));
      showToast(t("common.networkError"), "error");
    }
  }, [applyUnread, canManage, t]);

  const markAllRead = useCallback(async () => {
    const now = new Date().toISOString();
    const snapshot = entries;
    setEntries((current) => current.map((item) => (item.readAt ? item : {...item, readAt: now})));
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNotificationRead(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({all: true}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json() as {unread: number};
      applyUnread(payload.unread);
    } catch {
      setEntries(snapshot);
      showToast(t("common.networkError"), "error");
    }
  }, [applyUnread, entries, t]);

  const remove = useCallback(async (entry: PiNotification) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNotification(entry.id), {method: "DELETE"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json() as {unread: number};
      setEntries((current) => current.filter((item) => item.id !== entry.id));
      applyUnread(payload.unread);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [applyUnread, t]);

  return (
    <AdminDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("pi.notifications.title")}
      contentClassName="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl lg:max-w-3xl"
    >
      <div className="grid gap-2 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {t("pi.notifications.unreadCount", {count: unread})}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={unread === 0 || !canManage}
            onClick={() => void markAllRead()}
          >
            <CheckCheck /> {t("pi.notifications.markAllRead")}
          </Button>
        </div>

        {entries.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-sm text-muted-foreground">
            <BellOff className="size-6" />
            {loading ? t("pi.notifications.loading") : t("pi.notifications.empty")}
          </div>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-[14px] border">
            {entries.map((entry) => {
              const failed = entry.status === "failed";
              const Glyph = failed ? AlertTriangle : KIND_GLYPH[entry.kind].icon;
              // 图标的三种配色：失败（红）/ 未读（主题色）/ 已读（灰）。
              const tone = failed
                ? "bg-destructive/10 text-destructive"
                : entry.readAt
                  ? "bg-muted text-muted-foreground"
                  : "bg-primary/10 text-primary";
              const glyphLabel = failed
                ? t("pi.notifications.failedBadge")
                : t(KIND_GLYPH[entry.kind].labelKey);
              // 摘要且正文是结构化 JSON 才走元素化渲染；其余回落 markdown。只解析一次。
              const digest = entry.kind === "digest" ? parseDigestNotification(entry.body) : null;
              return (
                <li key={entry.id} className="group relative">
                  <div className={`px-3 py-2.5 pr-10 ${entry.readAt ? "" : "bg-primary/5"}`}>
                    {/* 标题行是 button（可键盘触发标记已读）；正文单独渲染在下方，
                        不能塞进 button —— button 里只能放短语内容，div/p 是非法的。 */}
                    <button
                      type="button"
                      onClick={() => void markRead(entry)}
                      disabled={!canManage}
                      className="flex w-full items-center gap-2 text-left disabled:cursor-default"
                    >
                      <span
                        className={`flex size-5 shrink-0 items-center justify-center rounded-full ${tone}`}
                        title={glyphLabel}
                      >
                        <Glyph aria-hidden="true" className="size-3" />
                      </span>
                      <span className={`text-sm ${entry.readAt ? "font-medium text-muted-foreground" : "font-semibold"}`}>
                        {entry.title}
                      </span>
                      {failed ? (
                        <span className="shrink-0 rounded-full bg-destructive/10 px-1.5 py-px text-[10px] font-medium text-destructive">
                          {t("pi.notifications.failedBadge")}
                        </span>
                      ) : null}
                      <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground">
                        {formatAdminDbDateTime(entry.createdAt)}
                      </span>
                    </button>
                    {/* 摘要（digest）通知且正文是 pi.digest.v1 结构 → 元素化渲染（概要行 + 原位展开）；
                        其余（提醒 / AI 结果 / 失败 / 历史 markdown 摘要）照旧走 Markdown 预览。 */}
                    {digest !== null ? (
                      <DigestNotificationBody digest={digest} />
                    ) : (
                      <AdminMarkdownPreview
                        className="mt-1 border-0 bg-transparent p-0 text-xs [&_.wmde-markdown]:text-xs [&_.wmde-markdown]:leading-5"
                        source={entry.body}
                        variant="bare"
                      />
                    )}
                  </div>
                  {canManage ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("pi.notifications.remove")}
                      className="absolute top-2 right-2 opacity-0 transition group-hover:opacity-100"
                      onClick={() => void remove(entry)}
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {hasMore ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => last && void load(`${last.createdAt},${last.id}`)}
          >
            {loading ? t("pi.notifications.loading") : t("pi.rules.loadMore")}
          </Button>
        ) : null}
      </div>
    </AdminDialog>
  );
}
