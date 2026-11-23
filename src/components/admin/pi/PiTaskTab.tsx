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
import {CalendarDays, Check, CheckCircle2, Circle, CircleAlert, CircleDot, Flag, LoaderCircleIcon, Pencil, Play, Plus, Trash2, Workflow} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {toEpochMs, toInstant, todayUtcStart} from "@/shared/DateTime";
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
import {PI_TASK_PRIORITIES, PI_TASK_STATUSES, PI_TASK_TYPES, type PiTask, type PiTaskPriority, type PiTaskStatus, type PiTaskType} from "@/shared/Pi";
import {cn} from "@/lib/utils";

import {PiDeleteDialog} from "./PiDeleteDialog";

interface TasksResponse {
  entries: PiTask[];
}

type TaskFilter = "overdue" | "today" | "upcoming" | "completed";

interface TaskEditForm {
  title: string;
  description: string;
  status: PiTaskStatus;
  priority: PiTaskPriority;
  startAt: string;
  dueAt: string;
  taskType: PiTaskType;
  projectKey: string;
}

const EMPTY_FORM: TaskEditForm = {
  title: "",
  description: "",
  status: "todo",
  priority: "low",
  startAt: "",
  dueAt: "",
  taskType: "normal",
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

const TASK_TYPE_KEYS: Record<PiTaskType, string> = {
  ai_agent: "pi.tasks.typeAiAgent",
  normal: "pi.tasks.typeNormal",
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

  /** 单框新建：补开始日期为当天 UTC 零点、截止为本地今天 23:59:59，并记住添加时页签。 */
  const createTask = useCallback(async () => {
    const value = title.trim();
    if (!value || creating) return;
    const payload: Record<string, string> = {
      title: value,
      startAt: todayUtcStart(),
      dueAt: localTodayEndDb(),
      taskType: "normal",
    };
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
   * 未完成任务按开始日期（本地日界）三分：早于今天=逾期、等于今天=今天、晚于今天=预期执行。
   * start_at 为空回落旧 due_at 口径。逾期判定优先级最高——已逾期一律归逾期，localStorage
   * 页签标记只在非逾期（今天/预期执行）之间生效，不把逾期任务强行留在今天/预期执行。
   */
  const sections = useMemo(() => {
    const open = tasks.filter((task) => task.status !== "done");
    const todayText = localDateText(new Date());
    const localDay = (value: string): string => formatDue(value).slice(0, 10);
    const sectionOf = (task: PiTask): "overdue" | "today" | "upcoming" => {
      // ADR-0094（D1/R6）+ 逾期拆分：判定列 start_at，按本地日与今天比大小分三档。
      const startDay = task.startAt !== null ? localDay(task.startAt) : null;
      const dueDay = task.dueAt !== null ? localDay(task.dueAt) : null;
      const day = startDay ?? dueDay;
      if (day !== null && day < todayText) return "overdue";
      // 非逾期：新建任务按添加时页签固定（localStorage 标记）。
      const marked = addedTab[task.id];
      if (marked === "today" || marked === "upcoming") return marked;
      if (day !== null) return day === todayText ? "today" : "upcoming";
      // start_at 与 due_at 都为空的历史行（迁移已补值，此为双保险）。
      return task.status === "in_progress" ? "today" : "upcoming";
    };
    return {
      overdue: open.filter((task) => sectionOf(task) === "overdue")
        .sort((a, b) => (a.startAt ?? a.dueAt ?? "").localeCompare(b.startAt ?? b.dueAt ?? "")),
      today: open.filter((task) => sectionOf(task) === "today"),
      upcoming: open.filter((task) => sectionOf(task) === "upcoming")
        .sort((a, b) => (a.startAt ?? a.dueAt ?? "").localeCompare(b.startAt ?? b.dueAt ?? "")),
      completed: tasks.filter((task) => task.status === "done")
        .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? "")),
    };
  }, [addedTab, tasks]);

  const visible = sections[filter];
  const emptyDescription = filter === "overdue"
    ? t("pi.tasks.emptyOverdue")
    : filter === "today"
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
            {task.startAt ? (
              <span className="inline-flex items-center gap-1">
                <Play className="size-3" />
                {formatDue(task.startAt)}
              </span>
            ) : null}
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
            {task.taskType === "ai_agent" ? (
              <Badge tone="accent" className="mt-0">{t("pi.tasks.typeAiAgent")}</Badge>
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
          {value: "overdue", label: t("pi.ui.filterOverdue"), count: sections.overdue.length},
          {value: "completed", label: t("pi.ui.filterCompleted"), count: sections.completed.length},
        ]}
      />

      {/* 逾期是被动状态（过去未完成才产生），不提供主动新建入口；已完成同理。 */}
      {filter !== "completed" && filter !== "overdue" ? (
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
      startAt: task.startAt === null ? "" : toDateTimeLocal(task.startAt),
      dueAt: task.dueAt === null ? "" : toDateTimeLocal(task.dueAt),
      taskType: task.taskType,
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
  const taskTypeOptions: AdminSelectOption[] = PI_TASK_TYPES.map((value) => ({
    value,
    label: t(TASK_TYPE_KEYS[value]),
  }));
  const statusValue = statusOptions.find((option) => option.value === form.status) ?? statusOptions[0] ?? null;
  const priorityValue = priorityOptions.find((option) => option.value === form.priority) ?? priorityOptions[0] ?? null;
  const taskTypeValue = taskTypeOptions.find((option) => option.value === form.taskType) ?? taskTypeOptions[0] ?? null;

  const save = useCallback(async () => {
    if (!task || !form.title.trim() || saving || removing) return;
    // ADR-0094（D1/R7）：开始/截止日期必填且 start <= due，前端先挡一道（后端 schema 再挡一道）。
    if (form.startAt === "" || form.dueAt === "") {
      showToast(t("pi.tasks.timeRequired"), "error");
      return;
    }
    const startAt = fromDateTimeLocal(form.startAt);
    const dueAt = fromDateTimeLocal(form.dueAt);
    if (startAt > dueAt) {
      showToast(t("pi.tasks.startAfterDue"), "error");
      return;
    }
    const payload: Record<string, unknown> = {
      title: form.title.trim(),
      description: form.description.trim(),
      // 已完成任务不允许退回待办：编辑器保存时强制保持 done。
      status: task.status === "done" ? "done" : form.status,
      priority: form.priority,
      startAt,
      dueAt,
      taskType: form.taskType,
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
      contentClassName="flex max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden p-0"
      headerClassName="shrink-0 px-4 pt-4"
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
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
          <Label htmlFor="pi-task-notes">{t("pi.tasks.fieldContent")}</Label>
          <Textarea
            id="pi-task-notes"
            rows={8}
            value={form.description}
            disabled={readOnly}
            placeholder={t("pi.tasks.contentPlaceholder")}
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
            <Label>{t("pi.tasks.fieldType")}</Label>
            <AdminSelect
              ariaLabel={t("pi.tasks.fieldType")}
              options={taskTypeOptions}
              value={taskTypeValue}
              disabled={readOnly}
              onChange={(option) => setForm((cur) => ({...cur, taskType: option.value as PiTaskType}))}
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
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="pi-task-start">{t("pi.tasks.fieldStart")}（{t("pi.tasks.localTime")}）</Label>
            <Input
              id="pi-task-start"
              type="datetime-local"
              value={form.startAt}
              disabled={readOnly}
              onChange={(event) => setForm((cur) => ({...cur, startAt: event.target.value}))}
            />
          </div>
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
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-popover px-4 py-3">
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
