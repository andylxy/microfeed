/**
 * Pi 笔记编辑器（ADR-0085）：1:1 复刻 talorys `NoteEditor`（NotesPage.tsx:119-335）。
 *
 * 工具条（Write/Preview 分段、focus、加任务、保存状态、删除、保存）+ 内容区
 * （标题、元数据、项目下拉、编辑/预览）+ 自动保存（停止输入延时写回、失败退避、
 * 离开 flush、Cmd+S、beforeunload 警告）。正文写回走 PUT `mode:"overwrite"`。
 */

import {useCallback, useEffect, useMemo, useRef, useState} from "react";

import {
  ArrowLeft, Check, Crosshair, Eye, ListTodo, Pencil, Trash2,
} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminSelect, {type AdminSelectOption} from "@/components/admin/shared/AdminSelect";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {cn} from "@/lib/utils";
import {PI_NOTE_CONTENT_MAX, type PiNote, type PiProject} from "@/shared/Pi";
import {ADMIN_URLS} from "@/shared/StringUtils";

import {PiMarkdownWithTasks} from "./PiMarkdownWithTasks";
import {PiWriterEditor, taskStats, toggleTaskLine, type PiWriterHandle} from "./PiWriterEditor";
import {formatPiRelative, piRelativeLabels} from "./piFormat";

interface Props {
  note: PiNote;
  projects: PiProject[];
  onBack: () => void;
  onDeleted: () => void;
  onChanged: () => void;
  settleStaleWrite: (status: number, message: string, reset?: () => void) => boolean;
  busyId: string | null;
  setBusyId: (id: string | null) => void;
  /** 删除确认框针对的笔记 id：非 null 时抑制离开 flush，避免向待删笔记写回。 */
  pendingDeleteId: string | null;
}

type Mode = "edit" | "preview";

/** talorys autosaveDelay：失败次数指数退避，封顶 60 秒。 */
function autosaveDelay(failures: number): number {
  return Math.min(1000 * 2 ** failures, 60_000);
}

export function PiNoteEditor({
  note, projects, onBack, onDeleted, onChanged, settleStaleWrite, busyId, setBusyId, pendingDeleteId,
}: Props) {
  const {t} = useTranslation();
  const [saved, setSaved] = useState(note);
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content);
  const [projectKey, setProjectKey] = useState(note.projectKey);
  const [mode, setMode] = useState<Mode>(note.content === "" ? "edit" : "preview");
  const [focusMode, setFocusMode] = useState(
    () => typeof localStorage !== "undefined" && localStorage.getItem("microfeed.pi.notes.focus") === "1",
  );
  const editorRef = useRef<PiWriterHandle>(null);
  const saveFailures = useRef(0);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const deleted = useRef(false);

  // 删除确认框打开即置位：取消后再复位，确认后组件卸载保持 true 抑制离开 flush。
  useEffect(() => {
    deleted.current = pendingDeleteId === note.id;
  }, [pendingDeleteId, note.id]);

  useEffect(() => {
    // 与 talorys §132-136 一致：隐私模式 localStorage 不可用时就地失败，不静默吞错。
    localStorage.setItem("microfeed.pi.notes.focus", focusMode ? "1" : "0");
  }, [focusMode]);

  // talorys §160：空标题落库固定 "Untitled"（不随界面语言变化），比较用落库值而非原始输入。
  const savedTitle = title.trim() || "Untitled";
  const dirty =
    savedTitle !== saved.title ||
    content !== saved.content ||
    projectKey !== saved.projectKey;

  const buildBody = useCallback(() => ({
    mode: "overwrite",
    title: savedTitle,
    content,
    projectKey,
  }), [savedTitle, content, projectKey]);

  const save = useCallback(async () => {
    if (saving || busyId !== null) return;
    setSaving(true);
    setSaveFailed(false);
    setBusyId(note.id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNote(note.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify(buildBody()),
      });
      if (settleStaleWrite(res.status, t("errors.pi.notFound"), onBack)) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const updated = await res.json() as PiNote;
      // 只更新基准：PUT 在途时用户可能又输入了，回写 title/content 会覆盖新输入（talorys §172-175）。
      setSaved(updated);
      saveFailures.current = 0;
      onChanged();
    } catch {
      saveFailures.current++;
      setSaveFailed(true);
      showToast(t("common.networkError"), "error");
    } finally {
      setSaving(false);
      setBusyId(null);
    }
  }, [saving, busyId, note.id, buildBody, settleStaleWrite, t, onBack, onChanged, setBusyId]);

  // saveRef：自动保存 effect 依赖 dirty/title/content，不直接依赖 save（避免每次输入重建 save）。
  const saveRef = useRef(save);
  saveRef.current = save;

  // 离开前 flush pending（切笔记、返回列表、刷新）。
  const pending = useRef({dirty, body: buildBody()});
  pending.current = {dirty, body: buildBody()};
  useEffect(() => () => {
    if (!pending.current.dirty || deleted.current) return;
    // 离开时尽力刷一次 pending（talorys §183-191）；不吞错，由浏览器记录失败。
    void fetch(ADMIN_URLS.ajaxPiNote(note.id), {
      method: "PUT",
      headers: {"content-type": "application/json"},
      body: JSON.stringify({...pending.current.body, mode: "overwrite"}),
    });
  }, [note.id]);

  // 自动保存：停止输入后按失败次数延时触发。
  useEffect(() => {
    if (!dirty || saving || overLimit) return;
    const timer = setTimeout(() => void saveRef.current(), autosaveDelay(saveFailures.current));
    return () => clearTimeout(timer);
  }, [dirty, title, content, projectKey, saving]);

  // Cmd/Ctrl+S 手动保存。
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        if (dirty) void saveRef.current();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [dirty]);

  // 未保存离开警告。
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const toggleTask = useCallback((line: number) => {
    setContent((current) => toggleTaskLine(current, line));
  }, []);

  const projectOptions: AdminSelectOption[] = useMemo(() => [
    {label: t("pi.notes.noProject"), value: ""},
    ...projects.map((p) => ({label: p.name, value: p.id})),
  ], [projects, t]);
  const projectValue = projectOptions.find((o) => o.value === projectKey) ?? projectOptions[0];

  const labels = useMemo(() => piRelativeLabels(t), [t]);
  const relative = (value: string) => formatPiRelative(value, labels);
  const words = content.trim() ? content.trim().split(/\s+/).length : 0;
  const stats = taskStats(content);
  const pct = stats.total ? Math.round((stats.done / stats.total) * 100) : 0;
  const overLimit = content.length > PI_NOTE_CONTENT_MAX;

  return (
    <div className="flex h-full flex-col">
      {/* 工具条（talorys §239-283） */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-3">
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon" onClick={onBack} className="md:hidden" aria-label={t("common.back")}>
            <ArrowLeft />
          </Button>
          <div className="flex rounded-lg bg-muted p-0.5">
            <Button
              type="button" variant="ghost" size="sm"
              onClick={() => setMode("edit")}
              aria-pressed={mode === "edit"}
              className={cn(
                "h-7 gap-1.5 px-2.5 text-xs",
                mode === "edit" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
              )}
            >
              <Pencil className="size-3" /> {t("pi.notes.write")}
            </Button>
            <Button
              type="button" variant="ghost" size="sm"
              onClick={() => setMode("preview")}
              aria-pressed={mode === "preview"}
              className={cn(
                "h-7 gap-1.5 px-2.5 text-xs",
                mode === "preview" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
              )}
            >
              <Eye className="size-3" /> {t("pi.notes.preview")}
            </Button>
          </div>
          {mode === "edit" && (
            <>
              <Button
                type="button" variant="ghost" size="icon"
                onClick={() => setFocusMode((f) => !f)}
                aria-label={t("pi.notes.focusMode")}
                aria-pressed={focusMode}
                title={t("pi.notes.focusModeHint")}
                className={cn(focusMode && "text-primary")}
              >
                <Crosshair />
              </Button>
              <Button
                type="button" variant="ghost" size="icon"
                onClick={() => editorRef.current?.insertTask()}
                aria-label={t("pi.notes.addTodo")}
              >
                <ListTodo />
              </Button>
            </>
          )}
          <span role="status" className="ml-1 flex items-center">
            {saveFailed && dirty ? (
              <span className="rounded-md bg-destructive/15 px-1.5 py-0.5 text-xs font-medium text-destructive">
                {t("pi.notes.saveFailed")}
              </span>
            ) : saving ? (
              <span className="text-xs text-muted-foreground">{t("pi.notes.saving")}</span>
            ) : dirty ? (
              <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-600 dark:text-amber-400">
                {t("pi.notes.unsaved")}
              </span>
            ) : (
              <span className="hidden text-xs text-muted-foreground sm:inline">{t("pi.notes.saved")}</span>
            )}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="icon" onClick={onDeleted} aria-label={t("pi.notes.remove")}>
            <Trash2 />
          </Button>
          <Button type="button" size="sm" onClick={() => void save()} disabled={!dirty || saving || overLimit}>
            <Check /> {t("common.save")}
          </Button>
        </div>
      </div>

      {/* 内容区（talorys §284-325） */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[44rem] px-5 py-8 md:px-8 md:py-14">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={300}
            placeholder={t("pi.notes.titlePlaceholder")}
            aria-label={t("pi.notes.titlePlaceholder")}
            className="h-auto w-full border-0 bg-transparent px-0 py-0 text-2xl font-semibold tracking-tight shadow-none placeholder:text-muted-foreground focus-visible:border-0 focus-visible:ring-0"
          />

          {/* NoteMeta（talorys NoteMeta §338-357） */}
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{t("pi.notes.edited")} {relative(saved.updatedAt)}</span>
            <span>{words} {words === 1 ? t("pi.notes.word") : t("pi.notes.words")} · {Math.max(1, Math.round(words / 230))} {t("pi.notes.minRead")}</span>
            {stats.total > 0 && (
              <span className="flex items-center gap-2">
                <span className="h-1 w-16 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-primary transition-all" style={{width: `${pct}%`}} />
                </span>
                {stats.done}/{stats.total} {t("pi.notes.tasksDone")}
              </span>
            )}
          </div>

          <div className="mt-3 w-44 max-w-full">
            <AdminSelect
              ariaLabel={t("pi.notes.project")}
              options={projectOptions}
              value={projectValue}
              onChange={(option) => setProjectKey(option.value)}
            />
          </div>

          <div className="mt-6">
            {overLimit ? (
              <p className="text-sm text-destructive">{t("pi.notes.contentTooLong", {max: PI_NOTE_CONTENT_MAX})}</p>
            ) : mode === "edit" ? (
              <div
                className="min-h-[55vh] cursor-text pb-[30vh]"
                onClick={(e) => { if (e.target === e.currentTarget) editorRef.current?.focus(); }}
              >
                <PiWriterEditor
                  ref={editorRef}
                  value={content}
                  onChange={setContent}
                  focusMode={focusMode}
                  placeholder={t("pi.notes.writePlaceholder")}
                  aria-label={t("pi.notes.content")}
                />
              </div>
            ) : content ? (
              <PiMarkdownWithTasks source={content} onToggleTask={toggleTask} />
            ) : (
              <p className="text-sm text-muted-foreground">{t("pi.notes.emptyNote")}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
