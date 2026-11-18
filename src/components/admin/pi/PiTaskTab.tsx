/**
 * Pi 助手 · 任务 tab（ADR-0077 T04）：新建 / 完成（幂等）/ 删除 + 已完成折叠。
 */

import {useCallback, useEffect, useMemo, useState} from "react";

import {Check, Circle, Flag, ListTodo, Plus, Trash2} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import {Badge, type BadgeTone} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {PageHeader} from "@/components/ui/page-header";
import {StatusTabs} from "@/components/ui/status-tabs";
import {Textarea} from "@/components/ui/textarea";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {PiTask} from "@/shared/Pi";

interface TasksResponse {
  entries: PiTask[];
}

export function PiTaskTab() {
  const {t} = useTranslation();
  const [tasks, setTasks] = useState<PiTask[]>([]);
  const [title, setTitle] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [projectKey, setProjectKey] = useState("");
  type TaskFilter = "today" | "upcoming" | "completed";
  const [filter, setFilter] = useState<TaskFilter>("today");
  // 行点击开编辑对话框（参照 talorys TaskEditor）：缓存全字段，保存走 PUT。
  const [editing, setEditing] = useState<PiTask | null>(null);
  const [editForm, setEditForm] = useState({
    title: "", description: "", priority: 0, dueAt: "", projectKey: "",
  });

  const load = useCallback(async () => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiTasks(), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTasks((await res.json() as TasksResponse).entries ?? []);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const createTask = useCallback(async () => {
    const value = title.trim();
    if (!value) return;
    try {
      const payload: Record<string, string> = {title: value};
      if (dueAt.trim() !== "") payload.dueAt = dueAt.trim();
      if (projectKey.trim() !== "") payload.projectKey = projectKey.trim();
      const res = await fetch(ADMIN_URLS.ajaxPiTasks(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTitle("");
      setDueAt("");
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [dueAt, load, projectKey, t, title]);

  const completeTask = useCallback(async (id: string) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiTaskComplete(id), {method: "POST"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, t]);

  const removeTask = useCallback(async (id: string) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiTask(id), {method: "DELETE"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, t]);

  /** 打开编辑对话框并预填当前行全字段（参照 talorys TaskEditor）。 */
  const openEdit = useCallback((task: PiTask) => {
    setEditing(task);
    setEditForm({
      title: task.title,
      description: task.description ?? "",
      priority: task.priority ?? 0,
      dueAt: task.dueAt ?? "",
      projectKey: task.projectKey ?? "",
    });
  }, []);

  /** 保存编辑：PUT 全字段（schema 支持可选字段，空串即清空 dueAt/projectKey）。 */
  const saveTask = useCallback(async () => {
    if (!editing) return;
    const value = editForm.title.trim();
    if (!value) return;
    try {
      const payload: Record<string, unknown> = {
        title: value,
        description: editForm.description.trim(),
        priority: editForm.priority,
        dueAt: editForm.dueAt.trim(),
        projectKey: editForm.projectKey.trim(),
      };
      const res = await fetch(ADMIN_URLS.ajaxPiTask(editing.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEditing(null);
      showToast(t("pi.tasks.saved"), "success");
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [editForm, editing, load, t]);

  /** 纯前端分组（参照 talorys Tasks）：today = 今日到期或无截止的未完成任务；
   *  upcoming = 截止日在未来的未完成任务；completed = 已完成（按完成时间倒序）。 */
  const sections = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const open = tasks.filter((task) => task.status === "open");
    const isToday = (task: PiTask) =>
      !task.dueAt || task.dueAt.slice(0, 10) <= today;
    return {
      today: open.filter(isToday),
      upcoming: open.filter((task) => !isToday(task))
        .sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? "")),
      completed: tasks.filter((task) => task.status === "done")
        .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? "")),
    };
  }, [tasks]);

  const priorityTone = (priority: number): BadgeTone =>
    priority >= 8 ? "danger" : priority >= 5 ? "warning" : "neutral";

  const renderTask = (task: PiTask) => (
    <li className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/40">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="mt-0.5 shrink-0"
        aria-label={t("pi.tasks.complete")}
        onClick={() => void completeTask(task.id)}
        disabled={task.status === "done"}
      >
        {task.status === "done" ? (
          <Check className="text-primary" />
        ) : (
          <Circle />
        )}
      </Button>
      <button
        type="button"
        className="min-w-0 flex-1 text-left"
        onClick={() => openEdit(task)}
        aria-label={t("pi.tasks.edit")}
      >
        <p className={`text-sm leading-6 ${task.status === "done" ? "text-muted-foreground line-through" : ""}`}>
          {task.title}
        </p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {task.dueAt ? <span>{t("pi.tasks.duePlaceholder").replace(/（.*/, "")}: {task.dueAt}</span> : null}
          {task.projectKey ? <span>{task.projectKey}</span> : null}
          {task.description ? <span className="max-w-[16rem] truncate">{task.description}</span> : null}
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        {task.priority > 0 ? (
          <Badge tone={priorityTone(task.priority)}>
            <Flag className="mr-1 size-3" />
            {t("pi.tasks.priority")} {task.priority}
          </Badge>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("pi.tasks.remove")}
          onClick={() => void removeTask(task.id)}
        >
          <Trash2 />
        </Button>
      </div>
    </li>
  );

  const visible = sections[filter];

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-8 md:px-8">
      <PageHeader title={t("pi.tasks.title")} />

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
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void createTask();
          }}
        >
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t("pi.tasks.titlePlaceholder")}
            className="min-w-[12rem] flex-1"
          />
          <Input
            value={dueAt}
            onChange={(event) => setDueAt(event.target.value)}
            placeholder={t("pi.tasks.duePlaceholder")}
            className="w-44"
          />
          <Input
            value={projectKey}
            onChange={(event) => setProjectKey(event.target.value)}
            placeholder={t("pi.tasks.projectPlaceholder")}
            className="w-36"
          />
          <Button type="submit">
            <Plus /> {t("pi.tasks.create")}
          </Button>
        </form>
      ) : null}

      {visible.length === 0 ? (
        <EmptyState icon={<ListTodo />} title={t("pi.tasks.empty")} />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-[14px] border bg-card shadow-xs">
          {visible.map(renderTask)}
        </ul>
      )}

      <AdminDialog
        open={editing !== null}
        onOpenChange={(open) => { if (!open) setEditing(null); }}
        title={t("pi.tasks.edit")}
      >
        <div className="grid gap-3 p-4">
          <div className="grid gap-1.5">
            <label className="text-sm text-muted-foreground">{t("pi.tasks.fieldTitle")}</label>
            <Input
              value={editForm.title}
              onChange={(e) => setEditForm((cur) => ({...cur, title: e.target.value}))}
              autoFocus
            />
          </div>
          <div className="grid gap-1.5">
            <label className="text-sm text-muted-foreground">{t("pi.tasks.fieldNotes")}</label>
            <Textarea
              value={editForm.description}
              onChange={(e) => setEditForm((cur) => ({...cur, description: e.target.value}))}
              rows={3}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <label className="text-sm text-muted-foreground">{t("pi.tasks.priority")}</label>
              <Input
                type="number"
                min={0}
                max={9}
                value={editForm.priority}
                onChange={(e) => setEditForm((cur) => ({...cur, priority: Number(e.target.value)}))}
              />
            </div>
            <div className="grid gap-1.5">
              <label className="text-sm text-muted-foreground">{t("pi.tasks.fieldDue")}</label>
              <Input
                value={editForm.dueAt}
                onChange={(e) => setEditForm((cur) => ({...cur, dueAt: e.target.value}))}
                placeholder={t("pi.tasks.duePlaceholder")}
              />
            </div>
          </div>
          <div className="grid gap-1.5">
            <label className="text-sm text-muted-foreground">
              {t("pi.tasks.fieldProject")}（{t("pi.tasks.optional")}）
            </label>
            <Input
              value={editForm.projectKey}
              onChange={(e) => setEditForm((cur) => ({...cur, projectKey: e.target.value}))}
              placeholder={t("pi.tasks.projectPlaceholder")}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setEditing(null)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={!editForm.title.trim()} onClick={() => void saveTask()}>
              {t("common.save")}
            </Button>
          </div>
        </div>
      </AdminDialog>
    </div>
  );
}
