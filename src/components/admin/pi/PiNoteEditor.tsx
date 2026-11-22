/**
 * Pi 笔记编辑器（ADR-0085 / ADR-0086）。
 *
 * 工具条（Write/Preview 分段、保存状态、阅读宽度开关、删除、保存）+ 内容区
 * （标题、元数据、项目下拉、标签多选、编辑/预览）+ 自动保存（停止输入延时写回、
 * 失败退避、离开 flush、Cmd+S、beforeunload 警告）。正文写回走 PUT `mode:"overwrite"`。
 *
 * ADR-0086：编辑态换项目全功能 `AdminMarkdownEditor`（工具栏 + 高亮源码框），
 * 取代自研 `PiWriterEditor`；预览态沿用 `PiMarkdownWithTasks`（任务勾选）。
 * 标签候选按记忆页「分类快捷填入」的平铺色块多选（已选上色可摘、未选虚线可点），
 * 不用下拉。阅读宽度开关收窄正文列宽（偏好只存 localStorage）。
 * focusMode 随 PiWriterEditor 退役（AdminCodeEditor 无段落淡化机制）；加任务由
 * AdminMarkdownEditor 工具栏的 task-list 动作接管。
 */

import {useCallback, useEffect, useMemo, useRef, useState} from "react";

import {ArrowLeft, Check, Eye, Maximize2, Minimize2, Pencil, Trash2} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminMarkdownEditor from "@/components/admin/shared/AdminMarkdownEditor";
import AdminSelect, {type AdminSelectOption} from "@/components/admin/shared/AdminSelect";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {cn} from "@/lib/utils";
import {PI_NOTE_CONTENT_MAX, PI_NOTE_TAGS_MAX, type PiNote, type PiNoteTag, type PiProject} from "@/shared/Pi";
import {ADMIN_URLS} from "@/shared/StringUtils";

import {PiMarkdownWithTasks} from "./PiMarkdownWithTasks";
import {PiTagBadge} from "./PiTagBadge";
import {formatPiRelative, piRelativeLabels, taskStats, toggleTaskLine} from "./piFormat";

interface Props {
  note: PiNote;
  projects: PiProject[];
  /** 标签字典（全局共享，ADR-0086）；空数组 = 无字典或无 settings 权限。 */
  tags: PiNoteTag[];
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

/** 阅读宽度偏好只存前端（localStorage），不写库、不进 settings 表。 */
const READING_WIDTH_KEY = "pi.notes.readingWidth";

function readReadingWidthPref(): boolean {
  return window.localStorage.getItem(READING_WIDTH_KEY) === "narrow";
}

function writeReadingWidthPref(narrow: boolean): void {
  window.localStorage.setItem(READING_WIDTH_KEY, narrow ? "narrow" : "full");
}

export function PiNoteEditor({
  note, projects, tags, onBack, onDeleted, onChanged, settleStaleWrite, busyId, setBusyId, pendingDeleteId,
}: Props) {
  const {t} = useTranslation();
  const [saved, setSaved] = useState(note);
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content);
  const [projectKey, setProjectKey] = useState(note.projectKey);
  const [noteTags, setNoteTags] = useState<string[]>(note.tags ?? []);
  // 打开笔记默认进「写作」态（用户要求）：即便笔记已有正文也不再自动跳到预览，
  // 需看预览由用户自己点「预览」分段。
  const [mode, setMode] = useState<Mode>("edit");
  // 阅读宽度：超宽屏（>1600px）正文行太长时收窄到阅读列宽；偏好存 localStorage，
  // 切笔记/刷新后保留（编辑器按 key={note.id} 重挂，状态本身不跨笔记存）。
  const [narrowReading, setNarrowReading] = useState(() => readReadingWidthPref());
  const saveFailures = useRef(0);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const deleted = useRef(false);

  // 删除确认框打开即置位：取消后再复位，确认后组件卸载保持 true 抑制离开 flush。
  useEffect(() => {
    deleted.current = pendingDeleteId === note.id;
  }, [pendingDeleteId, note.id]);

  // 偏好变化即持久化（只影响前端渲染宽度，不写库）。
  useEffect(() => {
    writeReadingWidthPref(narrowReading);
  }, [narrowReading]);

  // 注：切笔记的状态刷新由 PiNotesTab 的 `key={selected.id}` 保证——id 变化时本
  // 组件整体卸载重挂，useState 重新取初值，无需在此按 note 同步。这里若再写一个
  // 依赖 [note] 的同步 effect，会因为列表 refetch 产生新 note 对象引用而把用户
  // 编辑到一半的标题/正文/标签重置掉，故刻意不加。

  // 列表里「重命名」当前笔记时只回灌标题：note.title 变化且本地标题尚未被手工
  // 编辑（仍等于上一版标题）才跟随；本地已改过标题则保留输入，不覆盖正在打的字。
  const previousNoteTitle = useRef(note.title);
  useEffect(() => {
    if (note.title === previousNoteTitle.current) return;
    const previous = previousNoteTitle.current;
    previousNoteTitle.current = note.title;
    setTitle((current) => (current === previous ? note.title : current));
    setSaved((current) => ({...current, title: note.title}));
  }, [note.title]);

  // talorys §160：空标题落库固定 "Untitled"（不随界面语言变化），比较用落库值而非原始输入。
  const savedTitle = title.trim() || "Untitled";
  // 标签是数组：按同序 id 串比较判断是否变动（去重后顺序稳定）。
  const tagsKey = noteTags.join("\u0000");
  const savedTagsKey = (saved.tags ?? []).join("\u0000");
  const dirty =
    savedTitle !== saved.title ||
    content !== saved.content ||
    projectKey !== saved.projectKey ||
    tagsKey !== savedTagsKey;

  const buildBody = useCallback(() => ({
    mode: "overwrite",
    title: savedTitle,
    content,
    projectKey,
    tags: noteTags,
  }), [savedTitle, content, projectKey, noteTags]);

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

  // saveRef：自动保存 effect 依赖 dirty/title/content/tags，不直接依赖 save（避免每次输入重建 save）。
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

  const overLimit = content.length > PI_NOTE_CONTENT_MAX;

  // 自动保存：停止输入后按失败次数延时触发。
  useEffect(() => {
    if (!dirty || saving || overLimit) return;
    const timer = setTimeout(() => void saveRef.current(), autosaveDelay(saveFailures.current));
    return () => clearTimeout(timer);
  }, [dirty, title, content, projectKey, tagsKey, saving]);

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

  // 标签多选（ADR-0086）：字典平铺成色块，点选/再点取消（参考记忆页「新增记忆」的
  // 分类快捷填入平铺范式，比下拉少一步展开）。用 noteTags.length（含字典已删的悬空 id）
  // 判上限：那正是写回 ext1 的载荷长度；若按可见 Badge 数判，会让载荷超 10 被 schema 拒。
  const atTagLimit = noteTags.length >= PI_NOTE_TAGS_MAX;

  const labels = useMemo(() => piRelativeLabels(t), [t]);
  const relative = (value: string) => formatPiRelative(value, labels);
  const words = content.trim() ? content.trim().split(/\s+/).length : 0;
  const stats = taskStats(content);
  const pct = stats.total ? Math.round((stats.done / stats.total) * 100) : 0;
  // 正文列宽：超宽屏满宽时行太长不好读，开「阅读宽度」收窄到 72rem 居中；窄屏本就满宽，开关无副作用。
  const readingWidthClass = narrowReading ? "mx-auto max-w-[72rem]" : "w-full";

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
          <Button
            type="button" variant="ghost" size="icon"
            onClick={() => setNarrowReading((value) => !value)}
            aria-pressed={narrowReading}
            aria-label={t("pi.notes.readingWidth")}
            title={t("pi.notes.readingWidth")}
          >
            {narrowReading ? <Maximize2 /> : <Minimize2 />}
          </Button>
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
        <div className={cn(readingWidthClass, "px-5 py-8 md:px-8 md:py-10")}>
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

          {/* 预览态项目/标签只读（用户要求）：预览只看不改，项目显纯文本、标签不可摘/不可贴；
              回「写作」分段才恢复可编辑。 */}
          {mode === "preview" ? (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span aria-label={t("pi.notes.project")}>{projectValue?.label ?? t("pi.notes.noProject")}</span>
            </div>
          ) : (
            <div className="mt-3 w-44 max-w-full">
              <AdminSelect
                ariaLabel={t("pi.notes.project")}
                options={projectOptions}
                value={projectValue}
                onChange={(option) => setProjectKey(option.value)}
              />
            </div>
          )}

          {/* 标签多选（ADR-0086）：字典平铺成色块——已选上色、点 × 摘除；未选灰虚线、点一下就贴上，
              天然多选（参考记忆页「新增记忆」的分类快捷填入平铺范式，比下拉少一步展开）。
              预览态只渲染已选标签的只读徽章（无 × ），隐藏未选虚线块与上限提示。 */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={t("pi.notes.tags")}>
            {mode === "preview" ? (
              tags.filter((tag) => noteTags.includes(tag.id)).map((tag) => (
                <PiTagBadge key={tag.id} name={tag.name} />
              ))
            ) : tags.length === 0 ? (
              <span className="text-xs text-muted-foreground">{t("pi.notes.noTagDictionary")}</span>
            ) : (
              tags.map((tag) => noteTags.includes(tag.id) ? (
                <PiTagBadge
                  key={tag.id}
                  name={tag.name}
                  onRemove={() => setNoteTags((ids) => ids.filter((id) => id !== tag.id))}
                  removeLabel={t("pi.notes.removeTag", {name: tag.name})}
                />
              ) : (
                <button
                  key={tag.id}
                  type="button"
                  disabled={atTagLimit}
                  onClick={() => setNoteTags((ids) => (ids.includes(tag.id) ? ids : [...ids, tag.id]))}
                  aria-label={t("pi.notes.addTagToNote", {name: tag.name})}
                  className="cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Badge className="border border-dashed border-border bg-transparent text-muted-foreground transition-colors hover:bg-muted">
                    {tag.name}
                  </Badge>
                </button>
              ))
            )}
          </div>
          {mode === "edit" && atTagLimit && tags.length > 0 && (
            <p className="mt-1.5 text-xs text-muted-foreground">
              {t("pi.notes.tagLimitReached", {max: PI_NOTE_TAGS_MAX})}
            </p>
          )}

          <div className="mt-6">
            {overLimit ? (
              <p className="text-sm text-destructive">{t("pi.notes.contentTooLong", {max: PI_NOTE_CONTENT_MAX})}</p>
            ) : mode === "edit" ? (
              <AdminMarkdownEditor
                value={content}
                onChange={setContent}
                hidePreview
                placeholder={t("pi.notes.writePlaceholder")}
                ariaLabel={t("pi.notes.content")}
              />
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
