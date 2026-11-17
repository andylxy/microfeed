/**
 * Pi 助手 · 记忆 tab（ADR-0077 T03）：三段事实（current / uncertain / historical）+
 * 冲突评审双列 + 4 操作（新建 / 纠错 / 删除 / 评审处理）+ FTS 搜索。
 *
 * 纠错走 `ajax/pi/facts/[id]/correct`（新行 active + 旧行 historical 同 batch）；
 * 删除是软删（deleted_at），评审链仍可追溯。
 */

import {useCallback, useEffect, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Button} from "@/components/ui/button";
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
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchResponse | null>(null);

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

  const renderFact = (fact: PiFact) => (
    <div key={fact.id} className="rounded-md border bg-card p-3">
      <p className="text-sm">{fact.content}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {fact.category ? <span>{fact.category}</span> : null}
        <Button type="button" variant="outline" onClick={() => setCorrecting({id: fact.id, text: fact.content})}>
          {t("pi.memory.correct")}
        </Button>
        <Button type="button" variant="outline" onClick={() => void removeFact(fact.id)}>
          {t("pi.memory.remove")}
        </Button>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 rounded-[14px] border bg-card p-4 shadow-xs">
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          className="min-h-[64px] rounded-md border bg-background p-2"
          placeholder={t("pi.memory.contentPlaceholder")}
        />
        <Button type="button" onClick={() => void createFact()}>{t("pi.memory.create")}</Button>
      </div>

      {correcting ? (
        <div className="flex flex-col gap-2 rounded-[14px] border bg-card p-4 shadow-xs">
          <textarea
            value={correcting.text}
            onChange={(event) => setCorrecting({id: correcting.id, text: event.target.value})}
            className="min-h-[64px] rounded-md border bg-background p-2"
          />
          <div className="flex gap-2">
            <Button type="button" onClick={() => void submitCorrection()}>{t("common.save")}</Button>
            <Button type="button" variant="outline" onClick={() => setCorrecting(null)}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex gap-2">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void search();
          }}
          className="flex-1 rounded-md border bg-background p-2"
          placeholder={t("pi.memory.searchPlaceholder")}
        />
        <Button type="button" variant="outline" onClick={() => void search()}>
          {t("pi.memory.search")}
        </Button>
      </div>

      {hits ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t("pi.memory.current")}</h3>
          {hits.current.map(renderFact)}
          {hits.uncertain.length > 0 ? (
            <>
              <h3 className="text-sm font-medium">{t("pi.memory.uncertain")}</h3>
              {hits.uncertain.map(renderFact)}
            </>
          ) : null}
          {hits.historical.length > 0 ? (
            <>
              <h3 className="text-sm font-medium">{t("pi.memory.historical")}</h3>
              {hits.historical.map(renderFact)}
            </>
          ) : null}
        </section>
      ) : (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t("pi.memory.current")}</h3>
          {facts.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("pi.memory.empty")}</p>
          ) : (
            facts.map(renderFact)
          )}
        </section>
      )}

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t("pi.memory.reviews")}</h3>
        {reviews.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("pi.memory.reviewsEmpty")}</p>
        ) : (
          reviews.map((review) => (
            <div key={review.id} className="rounded-md border bg-card p-3">
              <p className="text-sm break-all">{review.factId} ↔ {review.otherId}</p>
              {review.reason ? <p className="text-sm">{review.reason}</p> : null}
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" onClick={() => void resolveReview(review.id, "replace")}>
                  {t("pi.memory.actionReplace")}
                </Button>
                <Button type="button" variant="outline" onClick={() => void resolveReview(review.id, "merge")}>
                  {t("pi.memory.actionMerge")}
                </Button>
                <Button type="button" variant="outline" onClick={() => void resolveReview(review.id, "discard")}>
                  {t("pi.memory.actionDiscard")}
                </Button>
                <Button type="button" variant="outline" onClick={() => void resolveReview(review.id, "keep_both")}>
                  {t("pi.memory.actionKeepBoth")}
                </Button>
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
