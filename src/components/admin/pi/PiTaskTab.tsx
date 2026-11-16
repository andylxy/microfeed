/**
 * Pi 助手 · 任务 tab（ADR-0077 T04）：新建 / 完成（幂等）/ 删除 + 已完成折叠。
 */

import {useCallback, useEffect, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Button} from "@/components/ui/button";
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
  const [showDone, setShowDone] = useState(false);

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

  const open = tasks.filter((task) => task.status === "open");
  const done = tasks.filter((task) => task.status === "done");

  const renderTask = (task: PiTask) => (
    <div key={task.id} className="rounded-md border bg-card p-3">
      <p className="text-sm">{task.title}</p>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {task.dueAt ? <span>{task.dueAt}</span> : null}
        {task.projectKey ? <span>{task.projectKey}</span> : null}
        {task.status === "open" ? (
          <Button type="button" variant="outline" onClick={() => void completeTask(task.id)}>
            {t("pi.tasks.complete")}
          </Button>
        ) : null}
        <Button type="button" variant="outline" onClick={() => void removeTask(task.id)}>
          {t("pi.tasks.remove")}
        </Button>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 rounded-[14px] border bg-card p-4 shadow-xs">
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          className="rounded-md border bg-background p-2"
          placeholder={t("pi.tasks.titlePlaceholder")}
        />
        <div className="flex gap-2">
          <input
            value={dueAt}
            onChange={(event) => setDueAt(event.target.value)}
            className="flex-1 rounded-md border bg-background p-2"
            placeholder={t("pi.tasks.duePlaceholder")}
          />
          <input
            value={projectKey}
            onChange={(event) => setProjectKey(event.target.value)}
            className="flex-1 rounded-md border bg-background p-2"
            placeholder={t("pi.tasks.projectPlaceholder")}
          />
        </div>
        <Button type="button" onClick={() => void createTask()}>{t("pi.tasks.create")}</Button>
      </div>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t("pi.tasks.open")}</h3>
        {open.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("pi.tasks.empty")}</p>
        ) : (
          open.map(renderTask)
        )}
      </section>

      {done.length > 0 ? (
        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-medium">{t("pi.tasks.done")}</h3>
            <Button type="button" variant="outline" onClick={() => setShowDone(!showDone)}>
              {t("pi.tasks.showDone")}
            </Button>
          </div>
          {showDone ? done.map(renderTask) : null}
        </section>
      ) : null}
    </div>
  );
}
