/**
 * Pi 项目对话框（ADR-0085）：1:1 复刻 talorys `ProjectsDialog`（NotesPage.tsx:359-422）。
 *
 * 新建项目（name ≤200）+ 四态 status 下拉 + 删除确认（删项目只取消笔记归类、
 * 笔记保留，talorys「notes are kept and simply unassigned」）。全用项目组件。
 */

import {useCallback, useState} from "react";

import {Trash2} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import AdminSelect, {type AdminSelectOption} from "@/components/admin/shared/AdminSelect";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {PI_PROJECT_STATUSES, type PiProject, type PiProjectStatus} from "@/shared/Pi";
import {ADMIN_URLS} from "@/shared/StringUtils";

import {PiDeleteDialog} from "./PiDeleteDialog";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: PiProject[];
  onChanged: () => void;
}

export function PiProjectsDialog({open, onOpenChange, projects, onChanged}: Props) {
  const {t} = useTranslation();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PiProject | null>(null);

  // 显式字面量映射：i18n 扫描器只认调用里的字符串字面量参数，拼出来的键扫不到会静默显原始键。
  const statusLabels: Record<PiProjectStatus, string> = {
    active: t("pi.notes.projectStatus.active"),
    paused: t("pi.notes.projectStatus.paused"),
    completed: t("pi.notes.projectStatus.completed"),
    archived: t("pi.notes.projectStatus.archived"),
  };
  const statusOptions: AdminSelectOption[] = PI_PROJECT_STATUSES.map((s) => ({
    label: statusLabels[s],
    value: s,
  }));

  const create = useCallback(async () => {
    const value = name.trim();
    if (!value || creating) return;
    setCreating(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiProjects(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({name: value}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setName("");
      onChanged();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setCreating(false);
    }
  }, [name, creating, onChanged, t]);

  const changeStatus = useCallback(async (project: PiProject, status: PiProjectStatus) => {
    if (busyId !== null) return;
    setBusyId(project.id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiProject(project.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({status}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      onChanged();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId(null);
    }
  }, [busyId, onChanged, t]);

  const remove = useCallback(async () => {
    if (!deleting || busyId !== null) return;
    setBusyId(deleting.id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiProject(deleting.id), {method: "DELETE"});
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      setDeleting(null);
      onChanged();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId(null);
    }
  }, [deleting, busyId, onChanged, t]);

  return (
    <>
      <AdminDialog open={open} onOpenChange={onOpenChange} title={t("pi.notes.projects")}>
        <div className="grid gap-3 p-4">
          <p className="text-sm text-muted-foreground">{t("pi.notes.projectsDesc")}</p>
          <form
            className="flex gap-2"
            onSubmit={(e) => { e.preventDefault(); void create(); }}
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("pi.notes.newProject")}
              aria-label={t("pi.notes.projectName")}
              maxLength={200}
            />
            <Button type="submit" disabled={!name.trim() || creating}>{t("pi.notes.addProject")}</Button>
          </form>

          {projects.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">{t("pi.notes.noProjects")}</p>
          ) : (
            <ul className="divide-y">
              {projects.map((project) => (
                <li key={project.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-2">
                  <span className="min-w-0 text-sm [overflow-wrap:anywhere]">{project.name}</span>
                  <div className="flex items-center gap-1">
                    <div className="w-28">
                      <AdminSelect
                        ariaLabel={t("pi.notes.projectStatus.label")}
                        options={statusOptions}
                        value={statusOptions.find((o) => o.value === project.status) ?? statusOptions[0]}
                        onChange={(option) => void changeStatus(project, option.value as PiProjectStatus)}
                      />
                    </div>
                    <Button
                      type="button" variant="ghost" size="icon"
                      onClick={() => setDeleting(project)}
                      aria-label={t("pi.notes.deleteProject", {name: project.name})}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </AdminDialog>

      <PiDeleteDialog
        open={deleting !== null}
        onOpenChange={(next) => { if (!next) setDeleting(null); }}
        title={t("pi.notes.deleteProjectTitle")}
        description={t("pi.notes.deleteProjectMessage", {name: deleting?.name ?? ""})}
        actionLabel={t("pi.notes.remove")}
        busy={busyId !== null}
        onConfirm={() => void remove()}
      />
    </>
  );
}
