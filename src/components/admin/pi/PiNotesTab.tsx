/**
 * Pi 助手 · 笔记 tab（ADR-0077 T03）：project_key 分组 + 新建 + 追加正文 + FTS 检索。
 *
 * 追加走 `PUT ajax/pi/notes/[id]` 的 `{content}` 追加语义（方案 §6；库内条件判长，
 * >100,000 字符返回 400 invalidInput）；不做整段覆盖，避免并发编辑互相吃掉内容。
 */

import {useCallback, useEffect, useMemo, useState} from "react";

import {NotebookPen, Plus, Search, Trash2} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import AdminMarkdownPreview from "@/components/admin/shared/AdminMarkdownPreview";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {PiNote} from "@/shared/Pi";
import {formatPiRelative, piRelativeLabels} from "./piFormat";

interface NotesResponse {
  entries: PiNote[];
}

export function PiNotesTab() {
  const {t} = useTranslation();
  const [notes, setNotes] = useState<PiNote[]>([]);
  const [title, setTitle] = useState("");
  const [projectKey, setProjectKey] = useState("");
  const [appending, setAppending] = useState<{id: string; text: string} | null>(null);
  // 标题改名（后端 piNoteUpdateSchema.title 支持原地改；正文 content 是追加语义，不在此覆盖）。
  const [renaming, setRenaming] = useState<{id: string; title: string} | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<PiNote[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [newOpen, setNewOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNotes(), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setNotes((await res.json() as NotesResponse).entries ?? []);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const createNote = useCallback(async () => {
    const name = title.trim();
    if (!name) return;
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNotes(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        // content 是 create schema 必填字段（无 .optional()），新建时空串占位。
        body: JSON.stringify({title: name, content: "", projectKey: projectKey.trim()}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTitle("");
      setNewOpen(false);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, projectKey, t, title]);

  const appendToNote = useCallback(async () => {
    if (!appending) return;
    const text = appending.text.trim();
    if (!text) return;
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNote(appending.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({content: text}),
      });
      if (res.status === 400) {
        showToast(t("errors.pi.invalidInput"), "error");
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setAppending(null);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [appending, load, t]);

  /** 标题改名：PUT {title}（原地改，正文不参与）。 */
  const renameNote = useCallback(async () => {
    if (!renaming) return;
    const value = renaming.title.trim();
    if (!value) return;
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNote(renaming.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({title: value}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setRenaming(null);
      showToast(t("pi.notes.saved"), "success");
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, renaming, t]);

  const removeNote = useCallback(async (id: string) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNote(id), {method: "DELETE"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, t]);

  const search = useCallback(async () => {
    const value = query.trim();
    if (!value) {
      setHits(null);
      return;
    }
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNoteSearch(value), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setHits((await res.json() as NotesResponse).entries ?? []);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [query, t]);

  /** project_key 分组：空 key 归到「未分组」，其余按 key 排序稳定。 */
  const grouped = useMemo(() => {
    const source = hits ?? notes;
    const map = new Map<string, PiNote[]>();
    for (const note of source) {
      const key = note.projectKey === "" ? "" : note.projectKey;
      const list = map.get(key);
      if (list) list.push(note);
      else map.set(key, [note]);
    }
    return [...map.entries()].sort(([left], [right]) => left.localeCompare(right));
  }, [hits, notes]);

  const source = hits ?? notes;
  const selected = source.find((note) => note.id === selectedId) ?? null;
  const relative = (value: string) => formatPiRelative(value, piRelativeLabels(t));

  return (
    <div className="flex min-h-[32rem] flex-col gap-4 lg:flex-row">
      {/* 左栏：笔记列表 */}
      <aside className="flex w-full shrink-0 flex-col gap-3 lg:w-80">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold tracking-tight">{t("pi.notes.title")}</h2>
          <Button type="button" size="icon-sm" aria-label={t("pi.notes.newNote")} onClick={() => setNewOpen(true)}>
            <Plus />
          </Button>
        </div>
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void search(); }}>
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("pi.notes.searchPlaceholder")}
              className="pl-8"
            />
          </div>
          <Button type="submit" variant="outline" size="sm">{t("pi.notes.search")}</Button>
        </form>

        <div className="min-h-0 flex-1 overflow-y-auto rounded-[14px] border bg-card p-1.5 shadow-xs">
          {grouped.length === 0 ? (
            <p className="p-4 text-center text-sm text-muted-foreground">{t("pi.notes.empty")}</p>
          ) : (
            grouped.map(([key, list]) => (
              <section key={key || "__ungrouped"} className="mb-2 last:mb-0">
                <h3 className="px-2 py-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  {key || t("pi.notes.project")}
                </h3>
                <ul className="space-y-0.5">
                  {list.map((note) => (
                    <li key={note.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(note.id)}
                        className={`w-full rounded-lg px-2.5 py-2 text-left transition-colors ${
                          note.id === selectedId ? "bg-primary/10 text-foreground" : "hover:bg-muted/60"
                        }`}
                      >
                        <span className="block truncate text-sm font-medium">{note.title || note.id}</span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {relative(note.updatedAt)} · {note.content.replace(/[#*`>_\[\]]/g, "").slice(0, 60)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </aside>

      {/* 右栏：只读预览 + 追加 */}
      <section className="flex min-w-0 flex-1 flex-col gap-3">
        {selected ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 flex-1 truncate text-xl font-semibold tracking-tight">
                {selected.title || selected.id}
              </h2>
              <Button type="button" size="sm" variant="outline" onClick={() => setAppending({id: selected.id, text: ""})}>
                {t("pi.notes.append")}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setRenaming({id: selected.id, title: selected.title ?? ""})}>
                {t("pi.notes.rename")}
              </Button>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={t("pi.notes.remove")} onClick={() => void removeNote(selected.id)}>
                <Trash2 />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {selected.projectKey ? `${t("pi.notes.project")}: ${selected.projectKey} · ` : ""}
              {relative(selected.updatedAt)}
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-[14px] border bg-card p-5 shadow-xs">
              {selected.content ? (
                <AdminMarkdownPreview source={selected.content} />
              ) : (
                <p className="text-sm text-muted-foreground">{t("pi.notes.empty")}</p>
              )}
            </div>
          </>
        ) : (
          <EmptyState
            icon={<NotebookPen />}
            title={t("pi.notes.title")}
            description={t("pi.notes.empty")}
            action={
              <Button type="button" size="sm" onClick={() => setNewOpen(true)}>
                <Plus /> {t("pi.notes.newNote")}
              </Button>
            }
          />
        )}
      </section>

      <AdminDialog open={newOpen} onOpenChange={setNewOpen} title={t("pi.notes.newNote")}>
        <div className="grid gap-3 p-4">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("pi.notes.titlePlaceholder")} />
          <Input value={projectKey} onChange={(e) => setProjectKey(e.target.value)} placeholder={t("pi.notes.project")} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setNewOpen(false)}>{t("common.cancel")}</Button>
            <Button type="button" onClick={() => void createNote()}>{t("pi.notes.create")}</Button>
          </div>
        </div>
      </AdminDialog>

      <AdminDialog
        open={appending !== null}
        onOpenChange={(open) => { if (!open) setAppending(null); }}
        title={t("pi.notes.append")}
      >
        <div className="grid gap-3 p-4">
          <Textarea
            value={appending?.text ?? ""}
            onChange={(e) => setAppending((cur) => (cur ? {...cur, text: e.target.value} : cur))}
            placeholder={t("pi.notes.appendPlaceholder")}
            rows={6}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setAppending(null)}>{t("common.cancel")}</Button>
            <Button type="button" onClick={() => void appendToNote()}>{t("pi.notes.append")}</Button>
          </div>
        </div>
      </AdminDialog>

      <AdminDialog
        open={renaming !== null}
        onOpenChange={(open) => { if (!open) setRenaming(null); }}
        title={t("pi.notes.rename")}
      >
        <div className="grid gap-3 p-4">
          <Input
            value={renaming?.title ?? ""}
            onChange={(e) => setRenaming((cur) => (cur ? {...cur, title: e.target.value} : cur))}
            placeholder={t("pi.notes.titlePlaceholder")}
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setRenaming(null)}>{t("common.cancel")}</Button>
            <Button type="button" disabled={!renaming?.title.trim()} onClick={() => void renameNote()}>{t("common.save")}</Button>
          </div>
        </div>
      </AdminDialog>
    </div>
  );
}
