/**
 * 摘要（digest）通知的结构化正文渲染（pi.digest.v1）。
 *
 * 两层交互，对应「通知中心不要裸露全文」的要求：
 * - 收起：只显示一行概要元素（`已逾期 2 · 今天到期 0 · 还有 5 件没完成`），
 *   不铺全文；空章节不进概要（今天到期 0 条就不出现该 chip）。
 * - 展开：点概要行原位展开成**分段卡片**，每段列任务明细。
 *
 * 措辞全部走 i18n（章节标题 / 优先级 / 逾期天数 / 概要句），库里只放稳定 token；
 * `dueAt` 用 `formatAdminDbDateTime` 转本地时刻。老摘要通知没有 `pi.digest.v1`
 * 标记，`parseDigestNotification` 返回 null，调用方按旧 markdown 渲染，不进本组件。
 */

import {useState} from "react";

import {ChevronDown, ChevronUp, CircleDot} from "lucide-react";

import {useTranslation} from "@/client/i18n";
import {formatAdminDbDateTime} from "@/client/admin-date-format";
import {Badge} from "@/components/ui/badge";
import type {PiDigestNotification, PiDigestSection, PiDigestTask} from "@/shared/Pi";

/** 优先级 token → Badge tone + i18n 键。低/中低调，高/紧急醒目。 */
const PRIORITY_STYLE: Record<string, {tone: "neutral" | "accent" | "warning" | "danger"; labelKey: string}> = {
  low: {tone: "neutral", labelKey: "pi.tasks.priorityLow"},
  medium: {tone: "accent", labelKey: "pi.tasks.priorityMedium"},
  high: {tone: "warning", labelKey: "pi.tasks.priorityHigh"},
  urgent: {tone: "danger", labelKey: "pi.tasks.priorityUrgent"},
};

/** 章节标题的 i18n 键。 */
const SECTION_LABEL: Record<PiDigestSection["type"], string> = {
  overdue: "pi.notifications.digest.overdue",
  dueToday: "pi.notifications.digest.dueToday",
};

/** 一条任务明细：标题 + 到期时刻 + 逾期天数（仅逾期段）+ 优先级徽标。 */
function DigestTaskRow({task, isOverdue}: {task: PiDigestTask; isOverdue: boolean}): React.ReactElement {
  const {t} = useTranslation();
  const priority = PRIORITY_STYLE[task.priority];
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1 text-xs">
      <CircleDot aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      <span className="font-medium">{task.title}</span>
      <span className="text-muted-foreground">
        {t("pi.notifications.digest.dueAt", {date: formatAdminDbDateTime(task.dueAt)})}
      </span>
      {isOverdue ? (
        <Badge tone="danger" className="px-1.5 py-px text-[10px]">
          {t("pi.notifications.digest.overdueDays", {count: task.daysOverdue})}
        </Badge>
      ) : null}
      {priority ? (
        <Badge tone={priority.tone} className="px-1.5 py-px text-[10px]">
          {t(priority.labelKey)}
        </Badge>
      ) : null}
    </li>
  );
}

/** 一个章节卡片：标题（含总数）+ 任务明细；`showMore` 时提示还有多少条被截断。 */
function DigestSection({section}: {section: PiDigestSection}): React.ReactElement {
  const {t} = useTranslation();
  const isOverdue = section.type === "overdue";
  return (
    <div className="rounded-[10px] border bg-muted/30 p-2.5">
      <div className="mb-1 flex items-center gap-2 text-xs font-semibold">
        <span>{t(SECTION_LABEL[section.type])}</span>
        <Badge tone={isOverdue ? "danger" : "accent"} className="px-1.5 py-px text-[10px]">
          {section.count}
        </Badge>
      </div>
      <ul className="divide-y divide-border/60">
        {section.tasks.map((task, index) => (
          <DigestTaskRow key={`${task.title}-${task.dueAt}-${index}`} task={task} isOverdue={isOverdue} />
        ))}
      </ul>
      {section.count > section.tasks.length ? (
        <div className="mt-1 text-[11px] text-muted-foreground">
          {t("pi.notifications.digest.moreTasks", {count: section.count - section.tasks.length})}
        </div>
      ) : null}
    </div>
  );
}

export default function DigestNotificationBody({digest}: {digest: PiDigestNotification}): React.ReactElement {
  const {t} = useTranslation();
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="mt-1">
      {/* 概要元素行：可点，键盘可达。空章节不出 chip，避免「0」占位。 */}
      <button
        type="button"
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
        className="flex w-full flex-wrap items-center gap-1.5 text-left"
      >
        {digest.sections.map((section) => (
          <Badge
            key={section.type}
            tone={section.type === "overdue" ? "danger" : "accent"}
            className="px-1.5 py-px text-[10px]"
          >
            {t(SECTION_LABEL[section.type])} {section.count}
          </Badge>
        ))}
        <span className="text-xs text-muted-foreground">
          {t("pi.notifications.digest.openTotal", {count: digest.totalOpen})}
        </span>
        <span className="ml-auto flex items-center gap-0.5 text-[11px] text-muted-foreground">
          {expanded ? (
            <>
              {t("pi.notifications.digest.collapse")} <ChevronUp aria-hidden="true" className="size-3" />
            </>
          ) : (
            <>
              {t("pi.notifications.digest.expand")} <ChevronDown aria-hidden="true" className="size-3" />
            </>
          )}
        </span>
      </button>

      {/* opening 是规则里用户自定义的开场白（如「早上好」），有才显示，原样透出。 */}
      {expanded && digest.opening !== "" ? (
        <p className="mt-2 text-xs">{digest.opening}</p>
      ) : null}

      {expanded ? (
        <div className="mt-2 grid gap-2">
          {digest.sections.map((section) => (
            <DigestSection key={section.type} section={section} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
