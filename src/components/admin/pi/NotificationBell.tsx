/**
 * 侧栏品牌行右侧的铃铛 + 未读角标 + 通知中心入口。
 *
 * 60 秒轮询一次未读数（与 cron 同频）。项目没有 SSE / WebSocket，
 * talorys 那边也是 react-query 的 `refetchInterval` 轮询，形态一致。
 * 页面不可见时跳过请求，切回前台立刻补一次。
 *
 * 权限：复用 `CONTENT_PI_RULES_READ`。没有该权限的账号第一次请求就拿 403，
 * 组件自行隐藏 —— 不为一个角标去动权限码三镜像。
 */

import {useCallback, useEffect, useState} from "react";

import {Bell} from "lucide-react";

import {useTranslation} from "@/client/i18n";
import {ADMIN_URLS} from "@/shared/StringUtils";
import NotificationCenter from "./NotificationCenter";

const POLL_INTERVAL_MS = 60_000;

interface UnreadProbe {
  unread: number;
}

export default function NotificationBell() {
  const {t} = useTranslation();
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  /** 403 = 无权限，直接不渲染；网络抖动不隐藏（否则闪一下铃铛就消失）。 */
  const [forbidden, setForbidden] = useState(false);

  const refresh = useCallback(async () => {
    try {
      // limit=1：只要未读数，不把 50 条正文拉下来（每分钟一次）。
      const res = await fetch(ADMIN_URLS.ajaxPiNotifications({limit: 1}), {cache: "no-store"});
      if (res.status === 401 || res.status === 403) {
        setForbidden(true);
        return;
      }
      if (!res.ok) return;
      const page = await res.json() as UnreadProbe;
      setUnread(page.unread ?? 0);
    } catch {
      // 轮询失败保持旧值：下次轮询会自己纠正，不弹 toast 打扰。
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  if (forbidden) return null;

  return (
    <>
      <button
        type="button"
        aria-label={t("pi.notifications.open", {count: unread})}
        onClick={() => setOpen(true)}
        className="relative flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/40"
      >
        <Bell className="size-4" aria-hidden="true" />
        {unread > 0 ? (
          <span className="absolute -top-0.5 -right-0.5 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-4 font-semibold text-white">
            {unread > 9 ? "9+" : unread}
          </span>
        ) : null}
      </button>
      <NotificationCenter open={open} onOpenChange={setOpen} onUnreadChange={setUnread} />
    </>
  );
}
