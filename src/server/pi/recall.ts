/**
 * Pi 助手（ADR-0077）记忆召回层：把「当前有效事实」按预算裁成注入块。
 *
 * 一期只做关键词召回（FTS5）：
 * - 预算 `memoryTokenBudget` = min(1500, floor(maxContextTokens × 0.2))；
 * - 事实最多 8 条 + 偏好最多 4 条（`PI_MEMORY_MAX_FACTS` / `PI_MEMORY_MAX_PREFERENCES`）；
 * - 注入文本固定 3 段：current / uncertain / historical。
 *
 * 语义召回（bge-m3 1024 维、RRF k=60）属二期且默认关，本文件不实现。
 *
 * 历史意图（用户问「以前/之前/上次」）沿 `superseded_by` 回溯旧事实：
 * 硬上限 50 跳 + 已访问 id 集合判环，第 50 跳未遇根即停（防环、截断有界）。
 */

import type {PiDb, PiFact} from "./types";
import type {PiFactStatus} from "@/shared/Pi";
import {
  PI_MEMORY_MAX_FACTS,
  PI_MEMORY_MAX_PREFERENCES,
  PI_MEMORY_TOKEN_BUDGET,
} from "@/shared/Pi";
import {searchFacts} from "./store";

/** 历史意图触发词：命中即回溯被取代的事实链。 */
const PAST_PATTERN = /(以前|之前|上次|早先|过去|原来|previously|earlier|last time|used to)/iu;

/** 回溯硬上限：超过即视为设计截断（非 bug）。 */
const PREDECESSOR_MAX_HOPS = 50;

/** 偏好类事实的 category 标记（写库时由工具或人工打标）。 */
const PREFERENCE_CATEGORY = "preference";

export interface PiMemoryLimits {
  maxContextTokens: number;
}

/** 注入预算：模型上下文 token 的 20%，硬上限 1500。 */
export function memoryTokenBudget(limits: PiMemoryLimits): number {
  return Math.min(
    PI_MEMORY_TOKEN_BUDGET,
    Math.floor(limits.maxContextTokens * 0.2),
  );
}

export function isPastIntent(query: string): boolean {
  return PAST_PATTERN.test(query);
}

/**
 * 沿 `superseded_by` 回溯被取代的旧事实。
 *
 * 用一次「反向查」逐步前进：每跳查 `superseded_by = 当前id` 的行，取它的 id 继续；
 * 已访问集合判环，50 跳截断。返回顺序为「最近被取代 → 更早」，不含起始行。
 * d1scan:ignore 走 pi_fact_superseded (superseded_by) 索引，每跳点查 ≤ 1 行链节点。
 */
export async function predecessors(
  db: PiDb,
  ownerUserId: string,
  factId: string,
): Promise<PiFact[]> {
  const chain: PiFact[] = [];
  const visited = new Set<string>([factId]);
  let cursor = factId;
  for (let hop = 0; hop < PREDECESSOR_MAX_HOPS; hop += 1) {
    const row = await db.prepare(
      "SELECT * FROM pi_fact WHERE owner_user_id = ? AND superseded_by = ? AND deleted_at IS NULL LIMIT 1",
    ).bind(ownerUserId, cursor).first();
    if (!row) break;
    const id = String(row.id ?? "");
    if (id === "" || visited.has(id)) break;
    visited.add(id);
    chain.push({
      id,
      content: String(row.content ?? ""),
      category: String(row.category ?? ""),
      source: String(row.source ?? ""),
      status: normalizeStatus(row.status),
      supersededBy: row.superseded_by == null ? null : String(row.superseded_by),
      validFrom: row.valid_from == null ? null : String(row.valid_from),
      validUntil: row.valid_until == null ? null : String(row.valid_until),
      createdAt: String(row.created_at ?? ""),
      updatedAt: String(row.updated_at ?? ""),
    });
    cursor = id;
  }
  return chain;
}

function normalizeStatus(value: unknown): PiFactStatus {
  const text = String(value ?? "");
  if (text === "historical" || text === "uncertain") return text;
  return "active";
}

/**
 * 召回注入用事实：FTS 命中（已强制 active + 未删）→ 偏好单独限 4 条、其余限 8 条。
 * 历史意图时额外回溯被取代链，只取内容不重复的旧行（最多补到 8 条上限）。
 */
export async function selectRelevantFacts(
  db: PiDb,
  ownerUserId: string,
  query: string,
): Promise<{current: PiFact[]; historical: PiFact[]}> {
  const hits = await searchFacts(db, ownerUserId, query, PI_MEMORY_MAX_FACTS + PI_MEMORY_MAX_PREFERENCES);
  const preferences: PiFact[] = [];
  const others: PiFact[] = [];
  for (const fact of hits) {
    if (fact.category === PREFERENCE_CATEGORY) {
      if (preferences.length < PI_MEMORY_MAX_PREFERENCES) preferences.push(fact);
    } else if (others.length < PI_MEMORY_MAX_FACTS) {
      others.push(fact);
    }
  }
  const current = [...others, ...preferences];

  if (!isPastIntent(query)) return {current, historical: []};

  const seen = new Set(current.map((fact) => fact.content));
  const historical: PiFact[] = [];
  for (const fact of current) {
    for (const old of await predecessors(db, ownerUserId, fact.id)) {
      if (seen.has(old.content)) continue;
      seen.add(old.content);
      historical.push(old);
      if (historical.length >= PI_MEMORY_MAX_FACTS) break;
    }
    if (historical.length >= PI_MEMORY_MAX_FACTS) break;
  }
  return {current, historical};
}

export interface PiFactSections {
  current: PiFact[];
  uncertain: PiFact[];
  historical: PiFact[];
}

/** 3 段渲染：current 优先，uncertain 次之，historical 只在历史意图时出现。 */
export function renderFactSections(facts: {
  current: PiFact[];
  historical: PiFact[];
}): PiFactSections {
  return {
    current: facts.current.filter((fact) => fact.status === "active"),
    uncertain: facts.current.filter((fact) => fact.status === "uncertain"),
    historical: facts.historical,
  };
}
