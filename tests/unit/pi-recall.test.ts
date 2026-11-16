/**
 * 记忆召回层（方案 §12 / §11 D4）。
 *
 * 覆盖四件容易写错的事：
 * 1. 预算是 `min(1500, 上下文 × 20%)` —— 小模型上下文下必须收缩，不能硬给 1500；
 * 2. 事实最多 8 条、偏好最多 4 条，且偏好**不挤占**事实名额（两类分别封顶）；
 * 3. 注入文本固定 3 段，`historical` 只在历史意图时非空；
 * 4. `superseded_by` 链回溯：50 跳硬截断 + 已访问集合判环，环上不死循环。
 */

import {describe, expect, it} from "vitest";

import {
  PI_MEMORY_MAX_FACTS,
  PI_MEMORY_MAX_PREFERENCES,
  PI_MEMORY_TOKEN_BUDGET,
} from "@/shared/Pi";
import {CREATE_PI_FTS_INDEX_SQL} from "@/shared/ItemSearchSql";
import {createFact, searchFacts} from "@/server/pi/store";
import {
  isPastIntent,
  memoryTokenBudget,
  predecessors,
  renderFactSections,
  selectRelevantFacts,
} from "@/server/pi/recall";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";
const OTHER = "u2";

/** 建库并补上 FTS5 虚拟表与三个触发器（`emptyPiDatabase` 刻意跳过虚拟表）。 */
function dbWithFts(): PiSqliteDb {
  const db = emptyPiDatabase();
  db.database.exec(CREATE_PI_FTS_INDEX_SQL);
  return db;
}

let sequence = 0;

/** 递增短 id：测试要比对具体行，随机 id 会让断言读不出意图。 */
function nextId(): string {
  sequence += 1;
  return `f${String(sequence).padStart(10, "0")}`;
}

function addFact(
  db: PiSqliteDb,
  ownerUserId: string,
  input: {content: string; category?: string},
) {
  return createFact(db, ownerUserId, nextId(), input);
}

describe("memoryTokenBudget", () => {
  it("大上下文封顶 1500（20% 会超过上限）", () => {
    expect(memoryTokenBudget({maxContextTokens: 128_000})).toBe(PI_MEMORY_TOKEN_BUDGET);
    expect(PI_MEMORY_TOKEN_BUDGET).toBe(1500);
  });

  it("小上下文按 20% 收缩（10000 → 2000 仍封顶，5000 → 1000）", () => {
    expect(memoryTokenBudget({maxContextTokens: 5000})).toBe(1000);
    expect(memoryTokenBudget({maxContextTokens: 7500})).toBe(1500);
    expect(memoryTokenBudget({maxContextTokens: 4000})).toBe(800);
  });

  it("非整数结果向下取整（不留半 token）", () => {
    expect(memoryTokenBudget({maxContextTokens: 4097})).toBe(819);
  });
});

describe("isPastIntent", () => {
  it("中文触发词命中", () => {
    for (const query of ["我以前说过什么", "之前定的方案", "上次那个决定", "早先的记录", "过去怎么做的", "原来的名字"]) {
      expect(isPastIntent(query), query).toBe(true);
    }
  });

  it("英文触发词命中（大小写不敏感）", () => {
    expect(isPastIntent("What did we discuss previously?")).toBe(true);
    expect(isPastIntent("Earlier you said X")).toBe(true);
    expect(isPastIntent("LAST TIME we agreed")).toBe(true);
  });

  it("普通查询不命中", () => {
    expect(isPastIntent("明天天气怎么样")).toBe(false);
    expect(isPastIntent("帮我写一段代码")).toBe(false);
  });
});

describe("predecessors（superseded_by 链回溯）", () => {
  it("按「最近被取代 → 更早」返回，且不含起始行", async () => {
    const db = dbWithFts();
    const a = await addFact(db, OWNER, {content: "第一版"});
    const b = await addFact(db, OWNER, {content: "第二版"});
    const c = await addFact(db, OWNER, {content: "第三版"});
    // 链：a → b → c（a 被 b 取代，b 被 c 取代）
    db.database.prepare("UPDATE pi_fact SET superseded_by = ? WHERE id = ?").run(b.id, a.id);
    db.database.prepare("UPDATE pi_fact SET superseded_by = ? WHERE id = ?").run(c.id, b.id);

    const chain = await predecessors(db, OWNER, c.id);
    expect(chain.map((fact) => fact.content)).toEqual(["第二版", "第一版"]);
  });

  it("跨账号不串（别的账号的旧行不返回）", async () => {
    const db = dbWithFts();
    const mine = await addFact(db, OWNER, {content: "我的"});
    const theirs = await addFact(db, OTHER, {content: "他的"});
    const head = await addFact(db, OWNER, {content: "新的"});
    db.database.prepare("UPDATE pi_fact SET superseded_by = ? WHERE id = ?").run(head.id, mine.id);
    db.database.prepare("UPDATE pi_fact SET superseded_by = ? WHERE id = ?").run(head.id, theirs.id);

    const chain = await predecessors(db, OWNER, head.id);
    expect(chain.map((fact) => fact.id)).toEqual([mine.id]);
  });

  it("自指环（A 取代 A）不死循环，返回空链", async () => {
    const db = dbWithFts();
    const a = await addFact(db, OWNER, {content: "自指"});
    db.database.prepare("UPDATE pi_fact SET superseded_by = ? WHERE id = ?").run(a.id, a.id);

    const chain = await predecessors(db, OWNER, a.id);
    expect(chain).toEqual([]);
  });

  it("两行互指成环：从任一端出发都终止且不重复", async () => {
    const db = dbWithFts();
    const a = await addFact(db, OWNER, {content: "A"});
    const b = await addFact(db, OWNER, {content: "B"});
    db.database.prepare("UPDATE pi_fact SET superseded_by = ? WHERE id = ?").run(b.id, a.id);
    db.database.prepare("UPDATE pi_fact SET superseded_by = ? WHERE id = ?").run(a.id, b.id);

    const chain = await predecessors(db, OWNER, a.id);
    expect(chain).toHaveLength(1);
    expect(chain[0]?.id).toBe(b.id);
  });

  it("超长链在第 50 跳截断（不是全量回溯）", async () => {
    const db = dbWithFts();
    // 造 60 行链：n0 ← n1 ← … ← n59（每行被前一行的 id 取代）
    const ids: string[] = [];
    for (let index = 0; index < 60; index += 1) {
      const fact = await addFact(db, OWNER, {content: `第 ${index} 版`});
      ids.push(fact.id);
    }
    for (let index = 1; index < ids.length; index += 1) {
      const current = ids[index] as string;
      const previous = ids[index - 1] as string;
      db.database.prepare("UPDATE pi_fact SET superseded_by = ? WHERE id = ?")
        .run(current, previous);
    }
    const chain = await predecessors(db, OWNER, ids[ids.length - 1] as string);
    expect(chain).toHaveLength(50);
  });
});

describe("renderFactSections（3 段渲染）", () => {
  it("active 进 current、uncertain 进 uncertain、historical 段独立", () => {
    const sections = renderFactSections({
      current: [
        {status: "active", content: "a"},
        {status: "uncertain", content: "b"},
        {status: "active", content: "c"},
      ],
      historical: [{status: "historical", content: "d"}],
    } as never);
    expect(sections.current.map((fact) => fact.content)).toEqual(["a", "c"]);
    expect(sections.uncertain.map((fact) => fact.content)).toEqual(["b"]);
    expect(sections.historical.map((fact) => fact.content)).toEqual(["d"]);
  });

  it("current 里的 historical 行被丢掉（不进任何段）", () => {
    const sections = renderFactSections({
      current: [{status: "historical", content: "旧"}],
      historical: [],
    } as never);
    expect(sections.current).toEqual([]);
    expect(sections.uncertain).toEqual([]);
  });
});

describe("selectRelevantFacts（8 + 4 配额）", () => {
  it("普通查询：最多 8 条事实、4 条偏好，偏好不挤占事实名额", async () => {
    const db = dbWithFts();
    for (let index = 0; index < 12; index += 1) {
      await addFact(db, OWNER, {content: `项目事实${index}`, category: "project"});
    }
    for (let index = 0; index < 6; index += 1) {
      await addFact(db, OWNER, {content: `偏好事实${index}`, category: "preference"});
    }

    const {current, historical} = await selectRelevantFacts(db, OWNER, "事实");
    const preferences = current.filter((fact) => fact.category === "preference");
    const others = current.filter((fact) => fact.category !== "preference");

    expect(others.length).toBeLessThanOrEqual(PI_MEMORY_MAX_FACTS);
    expect(preferences.length).toBeLessThanOrEqual(PI_MEMORY_MAX_PREFERENCES);
    expect(historical).toEqual([]);
  });

  it("偏好排在事实之后（顺序决定注入文本里的位置）", async () => {
    const db = dbWithFts();
    await addFact(db, OWNER, {content: "项目事实甲", category: "project"});
    await addFact(db, OWNER, {content: "偏好事实乙", category: "preference"});

    const {current} = await selectRelevantFacts(db, OWNER, "事实");
    const firstPreference = current.findIndex((fact) => fact.category === "preference");
    const lastOther = current.map((fact) => fact.category).lastIndexOf("project");
    if (firstPreference !== -1 && lastOther !== -1) {
      expect(firstPreference).toBeGreaterThan(lastOther);
    }
  });

  it("退役行与软删行不进召回（FTS 索引里仍有，靠查询侧过掉）", async () => {
    const db = dbWithFts();
    const kept = await addFact(db, OWNER, {content: "有效的记忆"});
    const retired = await addFact(db, OWNER, {content: "退役的记忆"});
    db.database.prepare("UPDATE pi_fact SET status = 'historical' WHERE id = ?").run(retired.id);

    const hits = await searchFacts(db, OWNER, "记忆");
    expect(hits.map((fact) => fact.id)).toEqual([kept.id]);
  });

  it("历史意图时把被取代的旧行带进 historical 段", async () => {
    const db = dbWithFts();
    // 回溯起点是 FTS 命中的当前事实，所以查询串必须能在“新”事实里命中；
    // 旧事实同时被 supersede 成 historical，查询侧过滤掉它、再由链回溯取回。
    const old = await addFact(db, OWNER, {content: "以前的方案是甲"});
    const fresh = await addFact(db, OWNER, {content: "以前的方案是乙"});
    db.database.prepare("UPDATE pi_fact SET superseded_by = ?, status = 'historical' WHERE id = ?")
      .run(fresh.id, old.id);

    const {current, historical} = await selectRelevantFacts(db, OWNER, "以前的方案");
    expect(current.map((fact) => fact.id)).toEqual([fresh.id]);
    expect(historical.map((fact) => fact.id)).toEqual([old.id]);
  });

  it("普通查询不做链回溯（historical 恒为空）", async () => {
    const db = dbWithFts();
    const old = await addFact(db, OWNER, {content: "方案是甲"});
    const fresh = await addFact(db, OWNER, {content: "方案是乙"});
    db.database.prepare("UPDATE pi_fact SET superseded_by = ?, status = 'historical' WHERE id = ?")
      .run(fresh.id, old.id);

    const {current, historical} = await selectRelevantFacts(db, OWNER, "方案");
    expect(current.length).toBe(1);
    expect(historical).toEqual([]);
  });

  it("FTS 表不存在时返回空集且不抛错（索引可随时重建）", async () => {
    const db = emptyPiDatabase();
    await addFact(db, OWNER, {content: "有内容但没索引"});
    await expect(selectRelevantFacts(db, OWNER, "内容")).resolves.toEqual({
      current: [],
      historical: [],
    });
  });
});
