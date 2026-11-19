/**
 * Pi 助手 · 记忆 tab（ADR-0077 T03）：三段事实（current / uncertain / historical）+
 * 冲突评审双列 + 4 操作（新建 / 纠错 / 删除 / 评审处理）+ FTS 搜索。
 *
 * 纠错走 `ajax/pi/facts/[id]/correct`（新行 active + 旧行 historical 同 batch）；
 * 删除是物理删除（ADR-0080），连同指向该事实的评审行一起删。
 */

import {useCallback, useEffect, useMemo, useState} from "react";

import {Brain, Pencil, Plus, Search, ShieldAlert, SquarePen, Trash2} from "lucide-react";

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
import type {PiFact, PiFactReview, PiFactReviewAction} from "@/shared/Pi";

interface FactsResponse {
  entries: PiFact[];
}

interface ReviewsResponse {
  entries: PiFactReview[];
}

interface SearchResponse {
  current: PiFact[];
  uncertain: PiFact[];
  historical: PiFact[];
}

export function PiMemoryTab() {
  const {t} = useTranslation();
  const [facts, setFacts] = useState<PiFact[]>([]);
  const [reviews, setReviews] = useState<PiFactReview[]>([]);
  const [draft, setDraft] = useState("");
  const [correcting, setCorrecting] = useState<{id: string; text: string} | null>(null);
  // 原地编辑（参照 talorys Memory 的行编辑；区别于纠错=新建历史行）：PUT 全字段。
  const [editing, setEditing] = useState<{id: string; content: string; category: string; source: string} | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchResponse | null>(null);
  type FactFilter = "all" | "current" | "uncertain" | "historical" | "review";
  const [filter, setFilter] = useState<FactFilter>("all");
  const [newOpen, setNewOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const [factsRes, reviewsRes] = await Promise.all([
        fetch(ADMIN_URLS.ajaxPiFacts(), {cache: "no-store"}),
        fetch(ADMIN_URLS.ajaxPiFactReviews(), {cache: "no-store"}),
      ]);
      if (factsRes.ok) setFacts((await factsRes.json() as FactsResponse).entries ?? []);
      if (reviewsRes.ok) setReviews((await reviewsRes.json() as ReviewsResponse).entries ?? []);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const createFact = useCallback(async () => {
    const content = draft.trim();
    if (!content) return;
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiFacts(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({content}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDraft("");
      setNewOpen(false);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [draft, load, t]);

  const submitCorrection = useCallback(async () => {
    if (!correcting) return;
    const content = correcting.text.trim();
    if (!content) return;
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiFactCorrect(correcting.id), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({factId: correcting.id, content}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setCorrecting(null);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [correcting, load, t]);

  /** 原地编辑保存：PUT 全字段（content/category/source），与纠错（新建历史行）分开。 */
  const saveFactEdit = useCallback(async () => {
    if (!editing) return;
    const content = editing.content.trim();
    if (!content) return;
    try {
      const payload: Record<string, string> = {content};
      if (editing.category.trim() !== "") payload.category = editing.category.trim();
      if (editing.source.trim() !== "") payload.source = editing.source.trim();
      const res = await fetch(ADMIN_URLS.ajaxPiFact(editing.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEditing(null);
      showToast(t("pi.memory.saved"), "success");
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [editing, load, t]);

  const removeFact = useCallback(async (id: string) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiFact(id), {method: "DELETE"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, t]);

  const resolveReview = useCallback(async (reviewId: string, action: PiFactReviewAction) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiFactReviews(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({reviewId, action}),
      });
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
      const res = await fetch(ADMIN_URLS.ajaxPiFactSearch(value), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setHits(await res.json() as SearchResponse);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [query, t]);

  const statusTone = (status: PiFact["status"]): BadgeTone =>
    status === "active" ? "success" : status === "uncertain" ? "warning" : "neutral";
  const statusLabel = (status: PiFact["status"]): string =>
    status === "active"
      ? t("pi.ui.filterCurrent")
      : status === "uncertain"
        ? t("pi.ui.filterUncertain")
        : t("pi.ui.filterHistorical");

  const renderFact = (fact: PiFact) => (
    <li key={fact.id} className="group flex items-start gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-6">{fact.content}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {fact.category ? <Badge>{fact.category}</Badge> : null}
          <Badge tone={statusTone(fact.status)}>{statusLabel(fact.status)}</Badge>
          <span>{fact.source}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("pi.memory.edit")}
          onClick={() => setEditing({id: fact.id, content: fact.content, category: fact.category ?? "", source: fact.source ?? ""})}
        >
          <SquarePen />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("pi.memory.correct")}
          onClick={() => setCorrecting({id: fact.id, text: fact.content})}
        >
          <Pencil />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("pi.memory.remove")}
          onClick={() => void removeFact(fact.id)}
        >
          <Trash2 />
        </Button>
      </div>
    </li>
  );

  /** 按 category 分组（参照 talorys Memory 的分组列表）；空 category 归「其他」。 */
  const groupFacts = (list: PiFact[]) => {
    const map = new Map<string, PiFact[]>();
    for (const fact of list) {
      const key = fact.category || "—";
      const group = map.get(key);
      if (group) group.push(fact);
      else map.set(key, [fact]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  };

  // 搜索态用三段合并；普通态用 facts。PiFact.status 自带，直接按 filter 筛。
  const allFacts = useMemo(
    () => (hits ? [...hits.current, ...hits.uncertain, ...hits.historical] : facts),
    [hits, facts],
  );
  const filtered = useMemo(() => {
    if (filter === "all") return allFacts;
    if (filter === "current") return allFacts.filter((f) => f.status === "active");
    if (filter === "uncertain") return allFacts.filter((f) => f.status === "uncertain");
    if (filter === "historical") return allFacts.filter((f) => f.status === "historical");
    return allFacts; // review 靠下方评审区呈现
  }, [allFacts, filter]);
  const groups = useMemo(() => groupFacts(filtered), [filtered]);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-8 md:px-8">
      <PageHeader
        title={t("pi.memory.title")}
        action={
          <Button type="button" size="sm" onClick={() => setNewOpen(true)}>
            <Plus /> {t("pi.memory.newFact")}
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <StatusTabs<FactFilter>
          value={filter}
          onValueChange={setFilter}
          items={[
            {value: "all", label: t("pi.ui.filterAll"), count: allFacts.length},
            {value: "current", label: t("pi.ui.filterCurrent")},
            {value: "uncertain", label: t("pi.ui.filterUncertain")},
            {value: "historical", label: t("pi.ui.filterHistorical")},
            {value: "review", label: t("pi.ui.filterNeedsReview"), count: reviews.length},
          ]}
        />
        <form
          className="ml-auto flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("pi.memory.searchPlaceholder")}
              className="w-52 pl-8"
            />
          </div>
          <Button type="submit" variant="outline">{t("pi.memory.search")}</Button>
        </form>
      </div>

      {filter === "review" ? (
        reviews.length === 0 ? (
          <EmptyState icon={<ShieldAlert />} title={t("pi.memory.reviewsEmpty")} />
        ) : (
          <section className="flex flex-col gap-3">
            {reviews.map((review) => (
              <div key={review.id} className="rounded-[14px] border border-amber-500/40 bg-card p-4 shadow-xs">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge tone="warning">{t("pi.memory.conflict")}</Badge>
                  <span className="font-mono">{review.factId} ↔ {review.otherId}</span>
                </div>
                {review.reason ? <p className="mt-2 text-sm">{review.reason}</p> : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button type="button" size="sm" onClick={() => void resolveReview(review.id, "replace")}>
                    {t("pi.memory.actionReplace")}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => void resolveReview(review.id, "merge")}>
                    {t("pi.memory.actionMerge")}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => void resolveReview(review.id, "discard")}>
                    {t("pi.memory.actionDiscard")}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => void resolveReview(review.id, "keep_both")}>
                    {t("pi.memory.actionKeepBoth")}
                  </Button>
                </div>
              </div>
            ))}
          </section>
        )
      ) : groups.length === 0 ? (
        <EmptyState icon={<Brain />} title={t("pi.memory.empty")} />
      ) : (
        <div className="flex flex-col gap-6">
          {groups.map(([category, list]) => (
            <section key={category} className="flex flex-col gap-2">
              <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {category} · {list.length}
              </h3>
              <ul className="divide-y divide-border overflow-hidden rounded-[14px] border bg-card shadow-xs">
                {list.map(renderFact)}
              </ul>
            </section>
          ))}
        </div>
      )}

      <AdminDialog open={newOpen} onOpenChange={setNewOpen} title={t("pi.memory.newFact")}>
        <div className="grid gap-3 p-4">
          <Textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("pi.memory.contentPlaceholder")}
            rows={4}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setNewOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" onClick={() => void createFact()}>{t("pi.memory.create")}</Button>
          </div>
        </div>
      </AdminDialog>

      <AdminDialog
        open={correcting !== null}
        onOpenChange={(open) => {
          if (!open) setCorrecting(null);
        }}
        title={t("pi.memory.correct")}
      >
        <div className="grid gap-3 p-4">
          <Textarea
            value={correcting?.text ?? ""}
            onChange={(event) =>
              setCorrecting((current) =>
                current ? {...current, text: event.target.value} : current,
              )
            }
            rows={4}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setCorrecting(null)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" onClick={() => void submitCorrection()}>{t("common.save")}</Button>
          </div>
        </div>
      </AdminDialog>

      <AdminDialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        title={t("pi.memory.edit")}
      >
        <div className="grid gap-3 p-4">
          <div className="grid gap-1.5">
            <label className="text-sm text-muted-foreground">{t("pi.memory.fieldContent")}</label>
            <Textarea
              value={editing?.content ?? ""}
              onChange={(e) => setEditing((cur) => (cur ? {...cur, content: e.target.value} : cur))}
              rows={4}
              autoFocus
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <label className="text-sm text-muted-foreground">{t("pi.memory.fieldCategory")}</label>
              <Input
                value={editing?.category ?? ""}
                onChange={(e) => setEditing((cur) => (cur ? {...cur, category: e.target.value} : cur))}
              />
            </div>
            <div className="grid gap-1.5">
              <label className="text-sm text-muted-foreground">{t("pi.memory.fieldSource")}</label>
              <Input
                value={editing?.source ?? ""}
                onChange={(e) => setEditing((cur) => (cur ? {...cur, source: e.target.value} : cur))}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setEditing(null)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={!editing?.content.trim()} onClick={() => void saveFactEdit()}>
              {t("common.save")}
            </Button>
          </div>
        </div>
      </AdminDialog>
    </div>
  );
}
