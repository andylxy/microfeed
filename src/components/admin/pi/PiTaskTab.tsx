/**
 * Pi 助手 · 任务页（ADR-0084）：三态状态 / 四档优先级，布局与交互参照 talorys Tasks。
 * 控件全部走项目组件（StatusTabs / Label / AdminSelect / Input / Textarea / AlertDialog）。
 */

import {useCallback, useEffect, useMemo, useState} from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {Badge, type BadgeTone} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {CalendarDays, Check, CheckCircle2, Circle, CircleAlert, CircleDot, Flag, LoaderCircleIcon, Pencil, Plus, Trash2, Workflow, Zap} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {toEpochMs, toInstant} from "@/shared/DateTime";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import AdminSelect, {type AdminSelectOption} from "@/components/admin/shared/AdminSelect";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {PageHeader} from "@/components/ui/page-header";
import {Skeleton} from "@/components/ui/skeleton";
import {StatusTabs} from "@/components/ui/status-tabs";
import {Textarea} from "@/components/ui/textarea";
import {ADMIN_URLS} from "@/shared/StringUtils";
import {PI_TASK_PRIORITIES, PI_TASK_STATUSES, type PiTask, type PiTaskPriority, type PiTaskStatus} from "@/shared/Pi";
import {cn} from "@/lib/utils";

import {PiDeleteDialog} from "./PiDeleteDialog";

interface TasksResponse {
  entries: PiTask[];
}

type TaskFilter = "today" | "upcoming" | "completed";

interface TaskEditForm {
  title: string;
  description: string;
  status: PiTaskStatus;
  priority: PiTaskPriority;
  dueAt: string;
  projectKey: string;
}

const EMPTY_FORM: TaskEditForm = {
  title: "",
  description: "",
  status: "todo",
  priority: "low",
  dueAt: "",
  projectKey: "",
};

const PRIORITY_TONE: Record<PiTaskPriority, BadgeTone> = {
  low: "neutral",
  medium: "neutral",
  high: "warning",
  urgent: "danger",
};

/** 本地时间补零。 */
function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 本地时区日期串 `YYYY-MM-DD`。 */
function localDateText(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 后端 UTC 串（`T19` 或 ISO）转本地日期时间 `YYYY-MM-DD HH:MM`，所有页签共用。 */
function formatDue(dueAt: string): string {
  const instant = toInstant(dueAt);
  if (instant === null) return dueAt;
  const date = new Date(instant);
  return `${localDateText(date)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 本地今天 23:59:59 转后端 UTC 串；「今天」「即将进行」新建任务共用同一截止口径。 */
function localTodayEndDb(): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59)
    .toISOString().replace("T", " ").slice(0, 19);
}

/** 后端 UTC 串转 datetime-local 控件值（本地时间）。 */
function toDateTimeLocal(dueAt: string): string {
  return formatDue(dueAt).replace(" ", "T");
}

/** datetime-local 控件值（本地时间）转后端 UTC 串。 */
function fromDateTimeLocal(value: string): string {
  return new Date(value).toISOString().replace("T", " ").slice(0, 19);
}

/** 截止日期是否不晚于本地今天；无标记的历史任务仍按此归组。 */
function isDueTodayOrEarlier(dueAt: string): boolean {
  return formatDue(dueAt).slice(0, 10) <= localDateText(new Date());
}

/** 添加时所在页签标记：只影响前端分组展示，不写库、不改任务数据。 */
const TAB_MARKER_KEY = "pi.tasks.addedTab";

function readTabMarkers(): Record<string, TaskFilter> {
  const raw = window.localStorage.getItem(TAB_MARKER_KEY);
  return raw ? JSON.parse(raw) as Record<string, TaskFilter> : {};
}

function writeTabMarker(id: string, tab: TaskFilter): void {
  const markers = readTabMarkers();
  markers[id] = tab;
  window.localStorage.setItem(TAB_MARKER_KEY, JSON.stringify(markers));
}

// 每档枚举必须有对应文案键：Record 类型让漏键在 typecheck 阶段暴露。
const PRIORITY_KEYS: Record<PiTaskPriority, string> = {
  low: "pi.tasks.priorityLow",
  medium: "pi.tasks.priorityMedium",
  high: "pi.tasks.priorityHigh",
  urgent: "pi.tasks.priorityUrgent",
};

const STATUS_KEYS: Record<PiTaskStatus, string> = {
  todo: "pi.tasks.statusTodo",
  in_progress: "pi.tasks.statusInProgress",
  done: "pi.tasks.statusDone",
};

export function PiTaskTab({canDeleteTask = false}: {canDeleteTask?: boolean}) {
  const {t} = useTranslation();
  const [tasks, setTasks] = useState<PiTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [title, setTitle] = useState("");
  const [filter, setFilter] = useState<TaskFilter>("today");
  const [editing, setEditing] = useState<PiTask | null>(null);
  const [creating, setCreating] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  /**
   * 自动完成开关的飞行中任务 id（ADR-0090 D6）。同一时刻只放一个请求出去：置位期间所有行的
   * 开关按钮都禁用、handler 也早退，避免连点把 `autoCompletable` 翻成与界面不一致的状态。
   */
  const [autoTogglingId, setAutoTogglingId] = useState<string | null>(null);
  const [addedTab, setAddedTab] = useState<Record<string, TaskFilter>>({});
  const [confirmTask, setConfirmTask] = useState<PiTask | null>(null);
  // 行尾删除按钮的确认框；仅超管（canDeleteTask）可见入口，未完成与已完成行都可能有。
  const [rowDeleteTask, setRowDeleteTask] = useState<PiTask | null>(null);

  // 页签标记在客户端 hydration 后读入，避免 SSR 与首帧的 localStorage 差异。
  useEffect(() => {
    setAddedTab(readTabMarkers());
  }, []);

  /**
   * 照搬 talorys useTasks：未完成与已完成分两路并发拉取，
   * 避免较长的已完成历史占满 limit 后把未完成任务挤出列表。
   */
  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const [openRes, doneRes] = await Promise.all([
        fetch(`${ADMIN_URLS.ajaxPiTasks()}?status=open&limit=200`, {cache: "no-store"}),
        fetch(`${ADMIN_URLS.ajaxPiTasks()}?status=done&limit=200`, {cache: "no-store"}),
      ]);
      if (!openRes.ok || !doneRes.ok) throw new Error(`HTTP ${openRes.status}/${doneRes.status}`);
      const [open, done] = await Promise.all([
        openRes.json() as Promise<TasksResponse>,
        doneRes.json() as Promise<TasksResponse>,
      ]);
      setTasks([...(open.entries ?? []), ...(done.entries ?? [])]);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 单框新建：「今天」「即将进行」都补本地今天 23:59:59 截止，并记住添加时页签。 */
  const createTask = useCallback(async () => {
    const value = title.trim();
    if (!value || creating) return;
    const payload: Record<string, string> = {title: value, dueAt: localTodayEndDb()};
    setCreating(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiTasks(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const created = await res.json() as PiTask;
      writeTabMarker(created.id, filter);
      setAddedTab((current) => ({...current, [created.id]: filter}));
      setTitle("");
      showToast(t("pi.tasks.added"), "success");
      await load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setCreating(false);
    }
  }, [creating, filter, load, t, title]);

  /** 写状态并刷新列表；pending 按 id 隔离，返回是否成功。 */
  const applyStatus = useCallback(async (task: PiTask, status: PiTaskStatus): Promise<boolean> => {
    if (togglingId !== null) return false;
    setTogglingId(task.id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiTask(task.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({status}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await load();
      return true;
    } catch {
      showToast(t("common.networkError"), "error");
      return false;
    } finally {
      setTogglingId(null);
    }
  }, [load, t, togglingId]);

  /**
   * 切换任务的「允许自动完成」开关（ADR-0090 D6）。
   *
   * 只写 `autoCompletable`，不动来源规则（`ext1` 是事实记录，不给用户改）。
   * 打开后仍需规则的机检判据成立才会自动标 done；判据是 `manual` 时开了也只走人确认。
   */
  const toggleAutoCompletable = useCallback(async (task: PiTask) => {
    if (autoTogglingId !== null) return;
    setAutoTogglingId(task.id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiTask(task.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({autoCompletable: !task.autoCompletable}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setAutoTogglingId(null);
    }
  }, [autoTogglingId, load, t]);

  /** 完成确认框里点确认：只写 done。完成入口是行尾「完成」按钮，角标不可点，无退回待办路径。 */
  const completeConfirmedTask = useCallback(async () => {
    if (!confirmTask || togglingId !== null) return;
    const applied = await applyStatus(confirmTask, "done");
    if (!applied) return;
    setConfirmTask(null);
    showToast(t("pi.tasks.markedDone"), "success");
  }, [applyStatus, confirmTask, t, togglingId]);

  const removeTask = useCallback(async (task: PiTask) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiTask(task.id), {method: "DELETE"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEditing(null);
      setRowDeleteTask(null);
      showToast(t("pi.tasks.deleted"), "success");
      await load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, t]);

  /**
   * 新建任务按添加时页签固定；历史任务无标记时仍按截止日期不晚于本地今天归「今天」。
   */
  const sections = useMemo(() => {
    const open = tasks.filter((task) => task.status !== "done");
    const sectionOf = (task: PiTask): "today" | "upcoming" => {
      const marked = addedTab[task.id];
      if (marked === "today" || marked === "upcoming") return marked;
      return (task.dueAt !== null && isDueTodayOrEarlier(task.dueAt)) ||
        (task.dueAt === null && task.status === "in_progress") ? "today" : "upcoming";
    };
    return {
      today: open.filter((task) => sectionOf(task) === "today"),
      upcoming: open.filter((task) => sectionOf(task) === "upcoming")
        .sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? "")),
      completed: tasks.filter((task) => task.status === "done")
        .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? "")),
    };
  }, [addedTab, tasks]);

  const visible = sections[filter];
  const emptyDescription = filter === "today"
    ? t("pi.tasks.emptyToday")
    : filter === "upcoming" ? t("pi.tasks.emptyUpcoming") : t("pi.tasks.emptyCompleted");

  const renderTask = (task: PiTask) => {
    const dueMs = toEpochMs(task.dueAt);
    const overdue = task.status !== "done" && dueMs !== null && dueMs < Date.now();
    const highPriority = (task.priority === "high" || task.priority === "urgent") && task.status !== "done";
    // 行尾删除按钮：仅超管可见，未完成与已完成两分支共用同一渲染，避免重复。
    const deleteButton = canDeleteTask ? (
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="mt-0.5 shrink-0 text-muted-foreground hover:text-destructive"
        aria-label={t("pi.tasks.remove")}
        onClick={() => setRowDeleteTask(task)}
      >
        <Trash2 className="size-4" />
      </Button>
    ) : null;
    return (
      <li key={task.id} className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/40">
        <StatusGlyph task={task} />
        <Button
          type="button"
          variant="ghost"
          className="min-w-0 flex-1 justify-start whitespace-normal px-0 text-left"
          onClick={() => setEditing(task)}
        >
          <span className={cn(
            "block text-[15px] leading-6",
            task.status === "done" && "text-muted-foreground line-through",
          )}
          >
            {task.title}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {task.dueAt ? (
              <span className={cn(
                "inline-flex items-center gap-1",
                overdue && "font-medium text-destructive",
              )}
              >
                <CalendarDays className="size-3" />
                {overdue ? t("pi.tasks.overdue", {date: formatDue(task.dueAt)}) : formatDue(task.dueAt)}
              </span>
            ) : null}
            {task.projectKey ? <span>{task.projectKey}</span> : null}
            {task.description ? <span className="max-w-[16rem] truncate">{task.description}</span> : null}
            {/* 来源规则标识（ADR-0089）：由规则创建/认领的任务显示来源，可追溯到自动化。 */}
            {task.sourceRuleId ? (
              <span className="inline-flex items-center gap-1">
                <Workflow className="size-3" />
                {t("pi.tasks.sourceRule", {id: task.sourceRuleId})}
              </span>
            ) : null}
            {/* 自动完成开关状态（ADR-0090 D6）：开了只代表「允许」，仍需规则判据成立才真自动完成。 */}
            {task.autoCompletable ? (
              <span className="inline-flex items-center gap-1 text-primary">
                <Zap className="size-3" />
                {t("pi.tasks.autoCompletableBadge")}
              </span>
            ) : null}
          </span>
        </Button>
        {highPriority ? (
          <Badge tone={PRIORITY_TONE[task.priority]} className="mt-2">
            <Flag className="mr-1 size-3" />
            {t(PRIORITY_KEYS[task.priority])}
          </Badge>
        ) : null}
        {task.status !== "done" ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground"
              aria-label={t("pi.tasks.edit")}
              onClick={() => setEditing(task)}
            >
              <Pencil className="size-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={togglingId !== null}
              className="mt-0.5 shrink-0 text-muted-foreground hover:text-primary"
              aria-label={t("pi.tasks.complete")}
              onClick={() => setConfirmTask(task)}
            >
              <Check className="size-4" />
            </Button>
            {/* 自动完成开关（ADR-0090 D6）：只对未完成任务开放，点击即切换并刷新。 */}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={autoTogglingId !== null}
              className={cn(
                "mt-0.5 shrink-0",
                task.autoCompletable
                  ? "text-primary hover:text-primary"
                  : "text-muted-foreground hover:text-primary",
              )}
              aria-label={t("pi.tasks.autoCompletableToggle")}
              title={t("pi.tasks.autoCompletableHint")}
              onClick={() => void toggleAutoCompletable(task)}
            >
              <Zap className="size-4" />
            </Button>
            {canDeleteTask ? deleteButton : null}
          </>
        ) : canDeleteTask ? (
          deleteButton
        ) : null}
      </li>
    );
  };

  return (
    <div className="flex w-full flex-col gap-5 px-4 py-8 md:px-8">
      {/* 布局偏离记录：原复刻 talorys §89 居中窄栏 mx-auto max-w-3xl，已按用户要求改 w-full 铺满详情页（同 memory 页）。 */}
      <PageHeader title={t("pi.tasks.title")} description={t("pi.tasks.description")} />

      <StatusTabs<TaskFilter>
        value={filter}
        onValueChange={setFilter}
        items={[
          {value: "today", label: t("pi.ui.filterToday"), count: sections.today.length},
          {value: "upcoming", label: t("pi.ui.filterUpcoming"), count: sections.upcoming.length},
          {value: "completed", label: t("pi.ui.filterCompleted"), count: sections.completed.length},
        ]}
      />

      {filter !== "completed" ? (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void createTask();
          }}
        >
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={filter === "today" ? t("pi.tasks.addForToday") : t("pi.tasks.addOne")}
            maxLength={200}
            aria-label={t("pi.tasks.newTask")}
          />
          <Button
            type="submit"
            disabled={!title.trim() || creating}
            aria-label={t("pi.tasks.add")}
          >
            {creating ? <LoaderCircleIcon className="animate-spin" /> : <Plus />}
            <span className="hidden sm:inline">{t("pi.tasks.add")}</span>
          </Button>
        </form>
      ) : null}

      {loading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-14 w-full rounded-xl" />
          ))}
        </div>
      ) : loadFailed ? (
        <EmptyState
          icon={<CircleAlert />}
          title={t("pi.tasks.loadFailed")}
          action={
            <Button type="button" variant="outline" onClick={() => void load()}>
              {t("common.retry")}
            </Button>
          }
        />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 />}
          title={filter === "completed" ? t("pi.tasks.emptyCompletedTitle") : t("pi.tasks.empty")}
          description={emptyDescription}
        />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          {visible.map(renderTask)}
        </ul>
      )}

      <AlertDialog
        open={confirmTask !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmTask(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("pi.tasks.completeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("pi.tasks.completeMessage", {title: confirmTask?.title ?? ""})}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={togglingId !== null}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              type="button"
              disabled={togglingId !== null}
              onClick={() => void completeConfirmedTask()}
            >
              {togglingId !== null && <LoaderCircleIcon aria-hidden="true" className="animate-spin" />}
              {t("pi.tasks.complete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={rowDeleteTask !== null}
        onOpenChange={(open) => {
          if (!open) setRowDeleteTask(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("pi.tasks.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("pi.tasks.deleteMessage", {title: rowDeleteTask?.title ?? ""})}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              type="button"
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (rowDeleteTask) void removeTask(rowDeleteTask); }}
            >
              {t("pi.tasks.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <TaskEditor
        task={editing}
        onClose={() => setEditing(null)}
        onSaved={load}
        onRemove={removeTask}
      />
    </div>
  );
}

function TaskEditor({
  task,
  onClose,
  onSaved,
  onRemove,
}: {
  task: PiTask | null;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
  onRemove: (task: PiTask) => void | Promise<void>;
}) {
  const {t} = useTranslation();
  const [form, setForm] = useState<TaskEditForm>(EMPTY_FORM);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  // 已完成任务整体只读：全部字段禁用、隐藏「删除」「保存」与删除确认框。
  const readOnly = task?.status === "done";

  useEffect(() => {
    if (!task) return;
    setForm({
      title: task.title,
      description: task.description ?? "",
      status: task.status,
      priority: task.priority,
      dueAt: task.dueAt === null ? "" : toDateTimeLocal(task.dueAt),
      projectKey: task.projectKey ?? "",
    });
    setConfirmDelete(false);
  }, [task]);

  const statusOptions: AdminSelectOption[] = PI_TASK_STATUSES.map((value) => ({
    value,
    label: t(STATUS_KEYS[value]),
  }));
  const priorityOptions: AdminSelectOption[] = PI_TASK_PRIORITIES.map((value) => ({
    value,
    label: t(PRIORITY_KEYS[value]),
  }));
  const statusValue = statusOptions.find((option) => option.value === form.status) ?? statusOptions[0] ?? null;
  const priorityValue = priorityOptions.find((option) => option.value === form.priority) ?? priorityOptions[0] ?? null;

  const save = useCallback(async () => {
    if (!task || !form.title.trim() || saving || removing) return;
    const payload: Record<string, unknown> = {
      title: form.title.trim(),
      description: form.description.trim(),
      // 已完成任务不允许退回待办：编辑器保存时强制保持 done。
      status: task.status === "done" ? "done" : form.status,
      priority: form.priority,
      dueAt: form.dueAt === "" ? null : fromDateTimeLocal(form.dueAt),
      projectKey: form.projectKey.trim(),
    };
    setSaving(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiTask(task.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      showToast(t("pi.tasks.saved"), "success");
      await onSaved();
      onClose();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setSaving(false);
    }
  }, [form, onClose, onSaved, removing, saving, t, task]);

  const remove = useCallback(async () => {
    if (!task || removing) return;
    setRemoving(true);
    try {
      await onRemove(task);
      setConfirmDelete(false);
    } finally {
      setRemoving(false);
    }
  }, [onRemove, removing, task]);

  return (
    <>
    <AdminDialog
      open={task !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={readOnly ? t("pi.tasks.viewDetail") : t("pi.tasks.edit")}
      disablePointerDismissal
    >
      <div className="space-y-4 p-4">
        {readOnly ? (
          <p className="text-sm text-muted-foreground">{t("pi.tasks.viewDetailHint")}</p>
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="pi-task-title">{t("pi.tasks.fieldTitle")}</Label>
          <Input
            id="pi-task-title"
            value={form.title}
            maxLength={200}
            autoFocus
            disabled={readOnly}
            onChange={(event) => setForm((cur) => ({...cur, title: event.target.value}))}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pi-task-notes">{t("pi.tasks.fieldNotes")}</Label>
          <Textarea
            id="pi-task-notes"
            rows={3}
            value={form.description}
            disabled={readOnly}
            onChange={(event) => setForm((cur) => ({...cur, description: event.target.value}))}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label>{t("pi.tasks.fieldStatus")}</Label>
            {task?.status === "done" ? (
              <div className="flex h-9 items-center px-3 text-sm">{t("pi.tasks.statusDone")}</div>
            ) : (
              <AdminSelect
                ariaLabel={t("pi.tasks.fieldStatus")}
                options={statusOptions}
                value={statusValue}
                onChange={(option) => setForm((cur) => ({...cur, status: option.value as PiTaskStatus}))}
              />
            )}
          </div>
          <div className="space-y-1.5">
            <Label>{t("pi.tasks.priority")}</Label>
            <AdminSelect
              ariaLabel={t("pi.tasks.priority")}
              options={priorityOptions}
              value={priorityValue}
              disabled={readOnly}
              onChange={(option) => setForm((cur) => ({...cur, priority: option.value as PiTaskPriority}))}
            />
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="pi-task-due">{t("pi.tasks.fieldDue")}（{t("pi.tasks.localTime")}）</Label>
            <Input
              id="pi-task-due"
              type="datetime-local"
              value={form.dueAt}
              disabled={readOnly}
              onChange={(event) => setForm((cur) => ({...cur, dueAt: event.target.value}))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pi-task-project">{t("pi.tasks.fieldProject")}（{t("pi.tasks.optional")}）</Label>
            <Input
              id="pi-task-project"
              value={form.projectKey}
              maxLength={64}
              disabled={readOnly}
              onChange={(event) => setForm((cur) => ({...cur, projectKey: event.target.value}))}
            />
          </div>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 border-t px-4 py-3">
        {readOnly ? (
          <span />
        ) : (
          <Button
            type="button"
            variant="ghost"
            className="text-destructive"
            disabled={saving || removing}
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 /> {t("pi.tasks.remove")}
          </Button>
        )}
        <div className="flex gap-2">
          <Button type="button" variant="ghost" disabled={saving || removing} onClick={onClose}>
            {readOnly ? t("common.close") : t("common.cancel")}
          </Button>
          {readOnly ? null : (
            <Button
              type="button"
              disabled={!form.title.trim() || saving || removing}
              onClick={() => void save()}
            >
              {saving && <LoaderCircleIcon aria-hidden="true" className="animate-spin" />}
              {t("common.save")}
            </Button>
          )}
        </div>
      </div>
    </AdminDialog>

    <PiDeleteDialog
      open={confirmDelete && !readOnly}
      onOpenChange={setConfirmDelete}
      title={t("pi.tasks.deleteTitle")}
      description={t("pi.tasks.deleteMessage", {title: task?.title ?? ""})}
      actionLabel={t("pi.tasks.remove")}
      busy={removing}
      onConfirm={() => void remove()}
    />
    </>
  );
}

/**
 * 行首状态角标：三态图标，纯展示不可点击（完成动作走行尾「完成」按钮）。
 * 容器 size-7(28px)+mt-1(4px)：实测中心落到 351，与删除/修改/完成按钮(icon-sm)同一水平线。
 * done=CheckCircle2 打勾（蓝）/ in_progress=CircleDot 外圆+圆心（绿）/ todo=Circle 空心（灰）。
 */
function StatusGlyph({task}: {task: PiTask}) {
  const {t} = useTranslation();
  const label = t(STATUS_KEYS[task.status]);
  return (
    <span
      className="mt-1 flex size-7 shrink-0 items-center justify-center"
      role="img"
      aria-label={label}
    >
      {task.status === "done" ? (
        <CheckCircle2 className="size-5 text-blue-500" />
      ) : task.status === "in_progress" ? (
        <CircleDot className="size-5 text-emerald-500" />
      ) : (
        <Circle className="size-5 text-muted-foreground" />
      )}
    </span>
  );
}
