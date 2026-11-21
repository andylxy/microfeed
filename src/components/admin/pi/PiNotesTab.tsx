/**
 * Pi 助手 · 笔记 tab（ADR-0077 T03）：project_key 分组 + 新建 + 追加正文 + FTS 检索。
 *
 * 追加走 `PUT ajax/pi/notes/[id]` 的 `{content}` 追加语义（方案 §6；库内条件判长，
 * >100,000 字符返回 400 invalidInput）；不做整段覆盖，避免并发编辑互相吃掉内容。
 *
 * 结构重做（参照 PiTaskTab talorys 范式）：PageHeader 页头、Skeleton 加载态、
 * 删除走 AlertDialog 二次确认、loadFailed 失败态、并发 pending 守卫。
 * 数据风险缓解：limit=200 防截断（后端默认 50）、搜索态删除后刷 hits 防幽灵 id、
 * 搜索 strip 双引号防 FTS5 syntax error、分组 key 用不可碰撞哨兵、追加框字符计数、
 * 404 走 `useStaleWriteSettler`、三个写操作成功后退搜索态（hits 是写前快照，
 * 留着看不见新建的行、追加后的正文、改名后的标题）。
 */

import {useCallback, useEffect, useMemo, useRef, useState} from "react";

import {NotebookPen, Plus, Search, Trash2} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import AdminMarkdownPreview from "@/components/admin/shared/AdminMarkdownPreview";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {PageHeader} from "@/components/ui/page-header";
import {Skeleton} from "@/components/ui/skeleton";
import {Textarea} from "@/components/ui/textarea";
import {PI_NOTE_CONTENT_MAX, type PiNote} from "@/shared/Pi";
import {ADMIN_URLS} from "@/shared/StringUtils";

import {PiDeleteDialog} from "./PiDeleteDialog";
import {formatPiRelative, piRelativeLabels} from "./piFormat";
import {UNGROUPED_KEY, groupByKey} from "./piGrouping";
import {useStaleWriteSettler} from "./piStaleWrite";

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
  // 新建请求在途守卫：后端没有标题唯一约束，双击会建出两条同名笔记。
  const [creating, setCreating] = useState(false);
  // 加载/失败两态（参照 PiTaskTab）：首帧出骨架，端点失败出重试空态而非空白。
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  // 并发守卫：任一写操作进行中时锁定按钮，防双击重复请求（照抄 PiTaskTab togglingId）。
  const [busyId, setBusyId] = useState<string | null>(null);
  // 行尾删除按钮的确认框。
  const [rowDeleteNote, setRowDeleteNote] = useState<PiNote | null>(null);

  // 在途搜索请求：连按两次搜索时旧响应可能后到，用它判断结果是否已过期。
  const searchAbort = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      // 显式 limit=200：后端 clampLimit(query.limit, 50) 默认 50 会静默截断（同 PiTaskTab）。
      const res = await fetch(`${ADMIN_URLS.ajaxPiNotes()}?limit=200`, {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setNotes((await res.json() as NotesResponse).entries ?? []);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * 退出搜索态：清空输入、丢掉在途搜索的响应、同步把 hits 归零。
   * 写操作改的就是这些笔记，旧命中留着会让已删 / 改过的行继续在屏上。
   */
  const exitSearch = useCallback(() => {
    searchAbort.current?.abort();
    searchAbort.current = null;
    setQuery("");
    setHits(null);
  }, []);

  /** 404 / 409 收尾：追加与改名共用，各传自己的文案与要收的面板。 */
  const settleStaleWrite = useStaleWriteSettler(load, exitSearch);

  const createNote = useCallback(async () => {
    const name = title.trim();
    if (!name || creating) return;
    setCreating(true);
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
      // 搜索态的左栏取的是 hits，刚建的这条不在旧命中里，不退搜索就看不见它。
      exitSearch();
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setCreating(false);
    }
  }, [creating, exitSearch, load, projectKey, t, title]);

  const appendToNote = useCallback(async () => {
    if (!appending || busyId !== null) return;
    const text = appending.text.trim();
    if (!text) return;
    setBusyId(appending.id);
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
      // 笔记已被别处删除：404 落到这里，不再往不存在的行里追加。
      if (settleStaleWrite(res.status, t("errors.pi.notFound"), () => setAppending(null))) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setAppending(null);
      // 正文变了，hits 里的旧预览会继续显示追加前的内容。
      exitSearch();
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId(null);
    }
  }, [appending, busyId, exitSearch, load, settleStaleWrite, t]);

  /** 标题改名：PUT {title}（原地改，正文不参与）。 */
  const renameNote = useCallback(async () => {
    if (!renaming || busyId !== null) return;
    const value = renaming.title.trim();
    if (!value) return;
    setBusyId(renaming.id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNote(renaming.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({title: value}),
      });
      // 笔记已被别处删除：改名无处可落。
      if (settleStaleWrite(res.status, t("errors.pi.notFound"), () => setRenaming(null))) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setRenaming(null);
      showToast(t("pi.notes.saved"), "success");
      // hits 里的标题是改名前的，留着左栏与详情都会显示旧名。
      exitSearch();
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId(null);
    }
  }, [busyId, exitSearch, load, renaming, settleStaleWrite, t]);

  /**
   * 删除笔记：DELETE 404 视为已删（幂等收尾，不弹错）；成功后若处于搜索态，
   * 同步从 hits 过滤掉被删行并清选中，避免幽灵 id 滞留（R4）。
   */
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

  /**
   * 搜索：先 abort 上一次在途请求，响应回来再比对 controller 是否仍是当前这次，
   * 不一致直接丢弃 —— 连按两次搜索时旧响应可能后到，会把新结果覆盖成旧的。
   */
  const search = useCallback(async () => {
    // strip 双引号：toFtsPhrase 用双引号包裹短语且内部零转义，输入含 " 会打破引号触发 FTS5 syntax error（500）。
    const value = query.trim().replaceAll('"', "");
    searchAbort.current?.abort();
    if (!value) {
      searchAbort.current = null;
      setHits(null);
      return;
    }
    const controller = new AbortController();
    searchAbort.current = controller;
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
      // 主动取消不是错误，丢弃即可；真实失败才提示。
      if (controller.signal.aborted) return;
      showToast(t("common.networkError"), "error");
    }
  }, [query, t]);

  /** 清空输入即退出搜索态：否则列表停在旧命中，与空搜索框对不上。 */
  useEffect(() => {
    if (query.trim() !== "") return;
    exitSearch();
  }, [query, exitSearch]);

  useEffect(() => () => searchAbort.current?.abort(), []);

  /** project_key 分组：空 key 归哨兵组「未分组」，其余按 key 排序稳定。 */
  const grouped = useMemo(() => groupByKey(hits ?? notes, (note) => note.projectKey), [hits, notes]);

  const source = hits ?? notes;
  const selected = source.find((note) => note.id === selectedId) ?? null;
  const labels = useMemo(() => piRelativeLabels(t), [t]);
  const relative = (value: string) => formatPiRelative(value, labels);
  // 追加框字符计数：现长 + 输入，上限取后端 PI_NOTE_CONTENT_MAX；JS .length（UTF-16）≥ SQLite 码点数，预检偏保守安全。
  const appendTotal = selected ? selected.content.length + (appending?.text.length ?? 0) : 0;
  const appendOverLimit = appendTotal > PI_NOTE_CONTENT_MAX;

  return (
    <div className="flex min-h-[32rem] flex-col gap-4">
      <PageHeader
        title={t("pi.notes.title")}
        action={
          <Button type="button" size="sm" onClick={() => setNewOpen(true)}>
            <Plus /> {t("pi.notes.newNote")}
          </Button>
        }
      />

      {loadFailed ? (
        <EmptyState
          icon={<NotebookPen />}
          title={t("pi.notes.loadFailed")}
          description={t("common.networkError")}
          action={
            <Button type="button" variant="outline" onClick={() => void load()}>
              {t("common.retry")}
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row">
          {/* 左栏：笔记列表 */}
          <aside className="flex w-full shrink-0 flex-col gap-3 lg:w-80">
            <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void search(); }}>
              <div className="relative min-w-0 flex-1">
                <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("pi.notes.searchPlaceholder")}
                  aria-label={t("pi.notes.searchPlaceholder")}
                  className="pl-8"
                />
              </div>
              <Button type="submit" variant="outline" size="sm">{t("pi.notes.search")}</Button>
            </form>

            <div className="min-h-0 flex-1 overflow-y-auto rounded-[14px] border bg-card p-1.5 shadow-xs">
              {loading ? (
                <div className="space-y-2 p-1.5">
                  {[0, 1, 2].map((index) => (
                    <Skeleton key={index} className="h-14 w-full rounded-xl" />
                  ))}
                </div>
              ) : grouped.length === 0 ? (
                <p className="p-4 text-center text-sm text-muted-foreground">{t("pi.notes.empty")}</p>
              ) : (
                grouped.map(([key, list]) => (
                  <section key={key} className="mb-2 last:mb-0">
                    <h3 className="px-2 py-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      {key === UNGROUPED_KEY ? t("pi.notes.ungrouped") : key}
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
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("pi.notes.remove")}
                    className="text-muted-foreground hover:text-destructive"
                    onClick={() => setRowDeleteNote(selected)}
                  >
                    <Trash2 />
                  </Button>
                </div>
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  {selected.projectKey ? <Badge tone="neutral">{selected.projectKey}</Badge> : null}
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
        </div>
      )}

      <AdminDialog open={newOpen} onOpenChange={setNewOpen} title={t("pi.notes.newNote")}>
        <div className="grid gap-3 p-4">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("pi.notes.titlePlaceholder")} />
          <Input value={projectKey} onChange={(e) => setProjectKey(e.target.value)} placeholder={t("pi.notes.project")} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setNewOpen(false)}>{t("common.cancel")}</Button>
            <Button type="button" disabled={creating || !title.trim()} onClick={() => void createNote()}>{t("pi.notes.create")}</Button>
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
          {/* 追加上限预检：超 100,000 字符后端返回 400，这里前置提示字符数。 */}
          <p className={`text-xs ${appendOverLimit ? "text-destructive" : "text-muted-foreground"}`}>
            {appendTotal} / {PI_NOTE_CONTENT_MAX}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setAppending(null)}>{t("common.cancel")}</Button>
            <Button type="button" disabled={busyId !== null || appendOverLimit} onClick={() => void appendToNote()}>{t("pi.notes.append")}</Button>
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
            <Button type="button" disabled={busyId !== null || !renaming?.title.trim()} onClick={() => void renameNote()}>{t("common.save")}</Button>
          </div>
        </div>
      </AdminDialog>

      <PiDeleteDialog
        open={rowDeleteNote !== null}
        onOpenChange={(open) => {
          if (!open) setRowDeleteNote(null);
        }}
        title={t("pi.notes.deleteTitle")}
        description={t("pi.notes.deleteMessage", {
          title: rowDeleteNote?.title || rowDeleteNote?.id || "",
        })}
        actionLabel={t("pi.notes.remove")}
        busy={busyId !== null}
        onConfirm={() => {
          if (rowDeleteNote) void removeNote(rowDeleteNote.id);
        }}
      />
    </div>
  );
}
