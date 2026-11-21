/**
 * 设置分区「Pi 笔记标签」（ADR-0086）。
 *
 * 标签字典全站单份、跨用户共享，存 `settings` 表 `pi_note_tags`。这里做增删改：
 * 加标签（名字 ≤30）、改名、删除（删字典项；笔记 `ext1` 里残留的 id 渲染时过滤，
 * 不影响笔记正文）。配色由标签名稳定哈希（`tagTone`），无需存色。
 *
 * 独立 fetch（同 `MailSettingsApp` 自治范式），不塞进 `SettingsApp` 的 `feed.onSubmit`
 * 重表单——字典是独立的 JSON 资源，GET/PUT 走 `ajax/pi/note-tags`。守卫与设置页对齐
 * （`content:settings:manage`），进得了设置页就能改。
 */

import {useCallback, useEffect, useState} from "react";

import {Pencil, Trash2} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {PI_NOTE_TAG_DICTIONARY_MAX, PI_NOTE_TAG_NAME_MAX, newPiNoteTagId, type PiNoteTag} from "@/shared/Pi";
import {ADMIN_URLS} from "@/shared/StringUtils";

import {PiDeleteDialog} from "@/components/admin/pi/PiDeleteDialog";
import {tagTone} from "@/components/admin/pi/piTagColors";

interface TagsResponse {
  entries: PiNoteTag[];
}

export default function PiNoteTagsSettingsApp() {
  const {t} = useTranslation();
  const [tags, setTags] = useState<PiNoteTag[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PiNoteTag | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiNoteTags(), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTags((await res.json() as TagsResponse).entries ?? []);
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  /** 整份覆盖写字典；本地已是最新的 tags，直接回传。 */
  const putAll = useCallback(async (next: PiNoteTag[]) => {
    const res = await fetch(ADMIN_URLS.ajaxPiNoteTags(), {
      method: "PUT",
      headers: {"content-type": "application/json"},
      body: JSON.stringify({tags: next}),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    setTags(next);
  }, []);

  const add = useCallback(async () => {
    const value = name.trim();
    if (!value || adding) return;
    if (tags.length >= PI_NOTE_TAG_DICTIONARY_MAX) {
      showToast(t("settings.piNoteTagsLimitReached", {max: PI_NOTE_TAG_DICTIONARY_MAX}), "error");
      return;
    }
    setAdding(true);
    try {
      const next = [...tags, {id: newPiNoteTagId(), name: value}];
      await putAll(next);
      setName("");
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setAdding(false);
    }
  }, [name, adding, tags, putAll, t]);

  const startRename = useCallback((tag: PiNoteTag) => {
    setRenamingId(tag.id);
    setRenameValue(tag.name);
  }, []);

  const commitRename = useCallback(async () => {
    if (!renamingId) return;
    const value = renameValue.trim();
    const target = tags.find((tag) => tag.id === renamingId);
    if (!value || !target || value === target.name) {
      setRenamingId(null);
      return;
    }
    setBusyId(renamingId);
    try {
      await putAll(tags.map((tag) => (tag.id === renamingId ? {...tag, name: value} : tag)));
      setRenamingId(null);
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId(null);
    }
  }, [renamingId, renameValue, tags, putAll, t]);

  const remove = useCallback(async () => {
    if (!deleting || busyId !== null) return;
    setBusyId(deleting.id);
    try {
      await putAll(tags.filter((tag) => tag.id !== deleting.id));
      setDeleting(null);
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId(null);
    }
  }, [deleting, busyId, tags, putAll, t]);

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("settings.piNoteTagsDesc")}</p>

      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("settings.piNoteTagsNamePlaceholder")}
          aria-label={t("settings.piNoteTagsNameLabel")}
          maxLength={PI_NOTE_TAG_NAME_MAX}
        />
        <Button type="submit" disabled={!name.trim() || adding}>
          {t("settings.piNoteTagsAdd")}
        </Button>
      </form>

      {loading ? (
        <p className="py-4 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
      ) : tags.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">{t("settings.piNoteTagsEmpty")}</p>
      ) : (
        <ul className="divide-y">
          {tags.map((tag) => {
            const tone = tagTone(tag.name);
            return (
              <li key={tag.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-2">
                {renamingId === tag.id ? (
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => { e.preventDefault(); void commitRename(); }}
                  >
                    <Input
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      aria-label={t("settings.piNoteTagsNameLabel")}
                      maxLength={PI_NOTE_TAG_NAME_MAX}
                      autoFocus
                      className="h-8"
                    />
                    <Button type="submit" size="sm" disabled={busyId !== null}>
                      {t("common.save")}
                    </Button>
                  </form>
                ) : (
                  <span className="flex min-w-0 items-center gap-2">
                    <span className={`size-2 shrink-0 rounded-full ${tone.dot}`} aria-hidden />
                    <Badge className={tone.badge}>{tag.name}</Badge>
                  </span>
                )}
                <div className="flex items-center gap-1">
                  <Button
                    type="button" variant="ghost" size="icon"
                    onClick={() => startRename(tag)}
                    disabled={busyId !== null}
                    aria-label={t("settings.piNoteTagsRename", {name: tag.name})}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    type="button" variant="ghost" size="icon"
                    onClick={() => setDeleting(tag)}
                    disabled={busyId !== null}
                    aria-label={t("settings.piNoteTagsDelete", {name: tag.name})}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <PiDeleteDialog
        open={deleting !== null}
        onOpenChange={(open) => { if (!open) setDeleting(null); }}
        title={t("settings.piNoteTagsDeleteTitle")}
        description={t("settings.piNoteTagsDeleteMessage", {name: deleting?.name ?? ""})}
        actionLabel={t("common.delete")}
        busy={busyId !== null}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
