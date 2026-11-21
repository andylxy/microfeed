/**
 * Pi 助手 · 笔记 tab（ADR-0077 / ADR-0085）：1:1 复刻 talorys NotesPage 布局与交互。
 *
 * 左栏：200ms 防抖搜索（无搜索按钮）、任务统计徽章、两行摘要、扁平列表、状态区分；
 * 右栏：PiNoteEditor（Write/Preview + 自动保存），由工单 05 接入。
 *
 * 数据风险缓解沿用既有机制：limit=200 防截断、搜索 strip 双引号防 FTS5 syntax error、
 * 搜索乱序响应丢弃、stale 404/409 走 useStaleWriteSettler、写后清搜索态。
 */

import {useCallback, useEffect, useMemo, useRef, useState} from "react";

import {CircleCheck, FolderKanban, LoaderCircle, NotebookPen, Plus, Search} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {cn} from "@/lib/utils";
import type {PiNote, PiProject} from "@/shared/Pi";
import {ADMIN_URLS} from "@/shared/StringUtils";

import {PiDeleteDialog} from "./PiDeleteDialog";
import {PiNoteEditor} from "./PiNoteEditor";
import {PiProjectsDialog} from "./PiProjectsDialog";
import {formatPiRelative, piRelativeLabels} from "./piFormat";
import {taskStats} from "./PiWriterEditor";
import {useStaleWriteSettler} from "./piStaleWrite";

interface NotesResponse {
  entries: PiNote[];
}

interface ProjectsResponse {
  entries: PiProject[];
}

/** talorys NotesPage 搜索防抖 200ms。 */
const SEARCH_DEBOUNCE_MS = 200;

export function PiNotesTab() {
  const {t} = useTranslation();
  const [notes, setNotes] = useState<PiNote[]>([]);
  const [projects, setProjects] = useState<PiProject[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [hits, setHits] = useState<PiNote[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [rowDeleteNote, setRowDeleteNote] = useState<PiNote | null>(null);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const searchAbort = useRef<AbortController | null>(null);

  // 200ms 防抖（talorys NotesPage §21-24）。
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const res = await fetch(`${ADMIN_URLS.ajaxPiNotes()}?limit=200`, {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setNotes((await res.json() as NotesResponse).entries ?? []);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadProjects = useCallback(async () => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiProjects(), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setProjects((await res.json() as ProjectsResponse).entries ?? []);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [t]);

  useEffect(() => {
    void load();
    void loadProjects();
  }, [load, loadProjects]);

  const exitSearch = useCallback(() => {
    searchAbort.current?.abort();
    searchAbort.current = null;
    setQuery("");
    setDebounced("");
    setHits(null);
  }, []);

  const settleStaleWrite = useStaleWriteSettler(load, exitSearch);

  /** 搜索：防抖值变化即查；abort 旧请求，响应回来比对 controller 丢弃过期结果。 */
  useEffect(() => {
    const value = debounced.replaceAll('"', "");
    searchAbort.current?.abort();
    if (!value) {
      searchAbort.current = null;
      setHits(null);
      return;
    }
    const controller = new AbortController();
    searchAbort.current = controller;
    const run = async () => {
      try {
        const res = await fetch(`${ADMIN_URLS.ajaxPiNoteSearch(value)}&limit=200`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as NotesResponse;
        if (searchAbort.current !== controller) return;
        setHits(data.entries ?? []);
      } catch {
        if (controller.signal.aborted) return;
        showToast(t("common.networkError"), "error");
      }
    };
    void run();
    return () => controller.abort();
  }, [debounced, t]);

  useEffect(() => () => searchAbort.current?.abort(), []);

  const source = hits ?? notes;
  const selected = source.find((note) => note.id === selectedId) ?? null;
  const labels = useMemo(() => piRelativeLabels(t), [t]);
  const relative = (value: string) => formatPiRelative(value, labels);

  const createNote = useCallback(async () => {
    if (creating) return;
    setCreating(true);
    try {
      // talorys：POST 空笔记 → 直接进入编辑态（空正文会切到 Write 模式）。
      const res = await fetch(ADMIN_URLS.ajaxPiNotes(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({title: "Untitled", content: ""}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const note = await res.json() as PiNote;
      exitSearch();
      setSelectedId(note.id);
      await load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setCreating(false);
    }
  }, [creating, exitSearch, load, t]);

  const removeNote = useCallback(async (id: string) => {
    if (busyId !== null) return;
    setBusyId(id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNote(id), {method: "DELETE"});
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      setRowDeleteNote(null);
      if (selectedId === id) setSelectedId("");
      setHits((current) => (current === null ? null : current.filter((note) => note.id !== id)));
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId(null);
    }
  }, [busyId, load, selectedId, t]);

  return (
    <div className="flex h-full min-h-[32rem] flex-col border">
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* 左栏：笔记列表（talorys §34-98） */}
        <aside className={cn(
          "w-full shrink-0 flex-col border-r md:flex md:w-80",
          selected ? "hidden md:flex" : "flex",
        )}>
          <div className="space-y-3 p-4">
            <div className="flex items-center justify-between">
              <h1 className="text-2xl font-semibold tracking-tight">{t("pi.notes.title")}</h1>
              <div className="flex gap-1">
                <Button
                  type="button" variant="ghost" size="icon"
                  aria-label={t("pi.notes.manageProjects")}
                  onClick={() => { void loadProjects(); setProjectsOpen(true); }}
                >
                  <FolderKanban />
                </Button>
                <Button
                  type="button" size="icon"
                  aria-label={t("pi.notes.newNote")}
                  disabled={creating}
                  onClick={() => void createNote()}
                >
                  {!creating && <Plus />}
                </Button>
              </div>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("pi.notes.searchPlaceholder")}
                aria-label={t("pi.notes.searchPlaceholder")}
                className="h-9 pl-9 text-sm"
              />
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
            {loadFailed ? (
              <div className="p-2" role="alert">
                <p className="text-sm text-destructive">{t("pi.notes.loadFailed")}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
                  {t("common.retry")}
                </Button>
              </div>
            ) : loading ? (
              <div className="flex justify-center py-10">
                <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
              </div>
            ) : source.length === 0 ? (
              <div className="p-4 text-center">
                <NotebookPen className="mx-auto mb-3 size-8 text-muted-foreground" />
                <p className="text-sm font-medium">{debounced ? t("pi.notes.noMatches") : t("pi.notes.noNotes")}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {debounced ? t("pi.notes.noMatchesDesc") : t("pi.notes.noNotesDesc")}
                </p>
              </div>
            ) : (
              <ul className="space-y-0.5">
                {source.map((note) => {
                  const stats = taskStats(note.content);
                  return (
                    <li key={note.id}>
                      <Button
                        type="button" variant="ghost"
                        onClick={() => setSelectedId(note.id)}
                        className={cn(
                          "h-auto w-full justify-start rounded-lg px-3 py-2.5 text-left",
                          note.id === selectedId ? "bg-muted" : "hover:bg-muted/60",
                        )}
                      >
                        <div className="flex items-center gap-2">
                          <p className="min-w-0 flex-1 truncate text-sm font-medium">{note.title || note.id}</p>
                          {stats.total > 0 && (
                            <span className={cn(
                              "flex shrink-0 items-center gap-1 text-[11px] tabular-nums",
                              stats.done === stats.total ? "text-primary" : "text-muted-foreground",
                            )}>
                              <CircleCheck className="size-3" />
                              {stats.done}/{stats.total}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-muted-foreground">
                          {relative(note.updatedAt)}
                          {note.content ? ` · ${note.content.replace(/[#*_`>\-[\]]/g, "").slice(0, 120)}` : ""}
                        </p>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        {/* 右栏：编辑器（工单 05 接入 PiNoteEditor 全部交互） */}
        <section className={cn("min-w-0 flex-1", !selected && "hidden md:block")}>
          {selected ? (
            <PiNoteEditor
              key={selected.id}
              note={selected}
              projects={projects}
              onBack={() => setSelectedId("")}
              onDeleted={() => setRowDeleteNote(selected)}
              onChanged={() => { exitSearch(); void load(); }}
              settleStaleWrite={settleStaleWrite}
              busyId={busyId}
              setBusyId={setBusyId}
              pendingDeleteId={rowDeleteNote?.id ?? null}
            />
          ) : (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <NotebookPen className="mb-4 size-9 text-muted-foreground" />
              <h3 className="text-base font-semibold">{t("pi.notes.selectNote")}</h3>
              <p className="mt-1.5 text-sm text-muted-foreground">{t("pi.notes.selectNoteDesc")}</p>
            </div>
          )}
        </section>
      </div>

      <PiProjectsDialog
        open={projectsOpen}
        onOpenChange={setProjectsOpen}
        projects={projects}
        onChanged={() => { void loadProjects(); void load(); }}
      />

      <PiDeleteDialog
        open={rowDeleteNote !== null}
        onOpenChange={(open) => { if (!open) setRowDeleteNote(null); }}
        title={t("pi.notes.deleteTitle")}
        description={t("pi.notes.deleteMessage", {title: rowDeleteNote?.title || rowDeleteNote?.id || ""})}
        actionLabel={t("pi.notes.remove")}
        busy={busyId !== null}
        onConfirm={() => { if (rowDeleteNote) void removeNote(rowDeleteNote.id); }}
      />
    </div>
  );
}
