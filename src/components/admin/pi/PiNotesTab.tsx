/**
 * Pi 助手 · 笔记 tab（ADR-0077 T03）：project_key 分组 + 新建 + 追加正文 + FTS 检索。
 *
 * 追加走 `PUT ajax/pi/notes/[id]` 的 `{content}` 追加语义（方案 §6；库内条件判长，
 * >100,000 字符返回 400 invalidInput）；不做整段覆盖，避免并发编辑互相吃掉内容。
 */

import {useCallback, useEffect, useMemo, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Button} from "@/components/ui/button";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {PiNote} from "@/shared/Pi";

interface NotesResponse {
  entries: PiNote[];
}

export function PiNotesTab() {
  const {t} = useTranslation();
  const [notes, setNotes] = useState<PiNote[]>([]);
  const [title, setTitle] = useState("");
  const [projectKey, setProjectKey] = useState("");
  const [appending, setAppending] = useState<{id: string; text: string} | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<PiNote[] | null>(null);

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
        body: JSON.stringify({title: name, projectKey: projectKey.trim()}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTitle("");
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

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 rounded-[14px] border bg-card p-4 shadow-xs">
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          className="rounded-md border bg-background p-2"
          placeholder={t("pi.notes.titlePlaceholder")}
        />
        <input
          value={projectKey}
          onChange={(event) => setProjectKey(event.target.value)}
          className="rounded-md border bg-background p-2"
          placeholder={t("pi.notes.project")}
        />
        <Button type="button" onClick={() => void createNote()}>{t("pi.notes.create")}</Button>
      </div>

      <div className="flex gap-2">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void search();
          }}
          className="flex-1 rounded-md border bg-background p-2"
          placeholder={t("pi.notes.searchPlaceholder")}
        />
        <Button type="button" variant="outline" onClick={() => void search()}>
          {t("pi.notes.search")}
        </Button>
      </div>

      {grouped.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("pi.notes.empty")}</p>
      ) : (
        grouped.map(([key, list]) => (
          <section key={key || "__ungrouped"} className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">{key || t("pi.notes.project")}</h3>
            {list.map((note) => (
              <div key={note.id} className="rounded-md border bg-card p-3">
                <p className="text-sm font-medium">{note.title || note.id}</p>
                <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">
                  {note.content}
                </pre>
                <div className="mt-2 flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setAppending({id: note.id, text: ""})}
                  >
                    {t("pi.notes.append")}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => void removeNote(note.id)}>
                    {t("pi.notes.remove")}
                  </Button>
                </div>
              </div>
            ))}
          </section>
        ))
      )}

      {appending ? (
        <div className="flex flex-col gap-2 rounded-[14px] border bg-card p-4 shadow-xs">
          <textarea
            value={appending.text}
            onChange={(event) => setAppending({id: appending.id, text: event.target.value})}
            className="min-h-[64px] rounded-md border bg-background p-2"
            placeholder={t("pi.notes.appendPlaceholder")}
          />
          <div className="flex gap-2">
            <Button type="button" onClick={() => void appendToNote()}>{t("pi.notes.append")}</Button>
            <Button type="button" variant="outline" onClick={() => setAppending(null)}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
