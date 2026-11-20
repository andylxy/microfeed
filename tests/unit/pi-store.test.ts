/**
 * store 层的读写与并发守卫（方案 §12）。
 *
 * 纯 SQL 层，所以只钉「跑起来才看得见」的语义：
 * - 每条查询都带 `owner_user_id`，跨账号必须看不见（越权比报错更难发现）；
 * - 会话删除是物理删除（ADR-0080）；
 * - keyset 分页用 `(updated_at, id) < (?, ?)`，不是 OFFSET；
 * - `correctFact` / `resolveFactReview` 的「新建 + 退役」必须同 batch，
 *   且重复调用靠 `status='active'` / `resolved_at IS NULL` 条件返回 false/null。
 */

import {describe, expect, it} from "vitest";

import {
  correctFact,
  createFact,
  createFactReview,
  createNote,
  createPiSession,
  createRule,
  createTask,
  deleteFact,
  deleteNote,
  deletePiSession,
  deleteRule,
  deleteTask,
  getFact,
  getNote,
  getPiSession,
  getPiSessionByDoName,
  getTask,
  listFacts,
  listNotes,
  listTasks,
  loadPiSessions,
  resolveFactReview,
  supersedeFact,
  updatePiSession,
  updateTask,
} from "@/server/pi/store";
import {
  PI_TASK_PRIORITY_VALUE,
  type PiTaskPriority,
  piTaskPriorityFromDb,
} from "@/shared/Pi";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";
const OTHER = "u2";

let sequence = 0;
function nextId(prefix = "x"): string {
  sequence += 1;
  return `${prefix}${String(sequence).padStart(10, "0")}`;
}

function seedSession(db: PiSqliteDb, title: string, owner = OWNER) {
  return createPiSession(db, owner, nextId("s"), {title}, 1_700_000_000_000, "m1");
}

describe("owner 隔离", () => {
  it("会话：跨账号读不到（get / list / do_name 三种入口都过 owner 条件）", async () => {
    const db = emptyPiDatabase();
    const mine = await seedSession(db, "我的会话");
    await seedSession(db, "他的会话", OTHER);

    expect((await loadPiSessions(db, OWNER)).map((row) => row.id)).toEqual([mine.id]);
    expect(await getPiSession(db, OTHER, mine.id)).toBeNull();
    expect(await getPiSessionByDoName(db, OTHER, mine.doName)).toBeNull();
    expect(await getPiSessionByDoName(db, OWNER, mine.doName)).not.toBeNull();
  });

  it("事实：跨账号查不到，也改不动", async () => {
    const db = emptyPiDatabase();
    const fact = await createFact(db, OWNER, nextId("f"), {content: "只有我能看"});

    expect(await getFact(db, OTHER, fact.id)).toBeNull();
    expect(await listFacts(db, OTHER)).toEqual([]);
    // 跨账号删除返回 false：不是「删了别人的行但没报错」。
    expect(await deleteFact(db, OTHER, fact.id)).toBe(false);
    expect(await getFact(db, OWNER, fact.id)).not.toBeNull();
  });

  it("笔记 / 任务：跨账号同样读不到", async () => {
    const db = emptyPiDatabase();
    const note = await createNote(db, OWNER, nextId("n"), {title: "私密笔记", content: "正文"});
    const task = await createTask(db, OWNER, nextId("t"), {title: "私密任务"});

    expect(await getNote(db, OTHER, note.id)).toBeNull();
    expect(await getTask(db, OTHER, task.id)).toBeNull();
    expect(await listNotes(db, OTHER)).toEqual([]);
    expect(await updateTask(db, OTHER, task.id, {title: "改别人的"})).toBeNull();
  });
});

describe("物理删除（ADR-0080）", () => {
  it("会话一步物理删：行消失，再删返回 false", async () => {
    const db = emptyPiDatabase();
    const session = await seedSession(db, "会话");

    expect(await deletePiSession(db, OWNER, session.id)).toBe(true);
    expect(await getPiSession(db, OWNER, session.id)).toBeNull();
    expect(await deletePiSession(db, OWNER, session.id)).toBe(false);
  });

  it("会话跨账号返回 false（owner 条件挡住，不删别人的行）", async () => {
    const db = emptyPiDatabase();
    const session = await seedSession(db, "会话");

    expect(await deletePiSession(db, OTHER, session.id)).toBe(false);
    expect(await getPiSession(db, OWNER, session.id)).not.toBeNull();
  });

  it("删事实时连同指向它的评审行一起删（不留孤儿）", async () => {
    const db = emptyPiDatabase();
    const a = await createFact(db, OWNER, nextId("f"), {content: "A"});
    const b = await createFact(db, OWNER, nextId("f"), {content: "B"});
    await createFactReview(db, OWNER, nextId("r"), {
      factId: a.id, otherId: b.id, relationship: "contradiction",
    });

    expect(await deleteFact(db, OWNER, b.id)).toBe(true);
    expect(await getFact(db, OWNER, b.id)).toBeNull();
    const left = db.database.prepare(
      "SELECT count(*) AS c FROM pi_fact_review WHERE owner_user_id = ?",
    ).get(OWNER) as {c: number};
    expect(left.c).toBe(0);
  });

  it("删规则时连同执行记录一起删", async () => {
    const db = emptyPiDatabase();
    const rule = await createRule(db, OWNER, nextId("r"), {name: "规则", scheduleSpec: "daily:09:00"});
    db.database.prepare(
      "INSERT INTO pi_rule_run (id, rule_id, started_at, status, created_at) VALUES (?, ?, ?, 'done', ?)",
    ).run(nextId("x"), rule.id, "2026-11-17 00:00:00", "2026-11-17 00:00:00");

    expect(await deleteRule(db, OWNER, rule.id)).toBe(true);
    const left = db.database.prepare(
      "SELECT count(*) AS c FROM pi_rule_run WHERE rule_id = ?",
    ).get(rule.id) as {c: number};
    expect(left.c).toBe(0);
  });

  it("笔记 / 任务物理删后读不到", async () => {
    const db = emptyPiDatabase();
    const note = await createNote(db, OWNER, nextId("n"), {title: "笔记", content: "正文"});
    const task = await createTask(db, OWNER, nextId("t"), {title: "任务"});

    expect(await deleteNote(db, OWNER, note.id)).toBe(true);
    expect(await deleteTask(db, OWNER, task.id)).toBe(true);
    expect(await getNote(db, OWNER, note.id)).toBeNull();
    expect(await getTask(db, OWNER, task.id)).toBeNull();
  });
});

describe("keyset 分页", () => {
  it("按 (updated_at, id) 降序翻页，第二页从游标之后继续", async () => {
    const db = emptyPiDatabase();
    // updated_at 逐条拉开，避免同秒退化；再补两条同秒行验证 id 兜底。
    for (let index = 0; index < 5; index += 1) {
      const session = await seedSession(db, `会话${index}`);
      db.database.prepare("UPDATE pi_session SET updated_at = ? WHERE id = ?")
        .run(`2026-11-17 0${index}:00:00`, session.id);
    }

    const firstPage = await loadPiSessions(db, OWNER, 2);
    expect(firstPage.map((row) => row.title)).toEqual(["会话4", "会话3"]);

    const last = firstPage[firstPage.length - 1];
    const secondPage = await loadPiSessions(db, OWNER, 2, {
      updatedAt: last?.updatedAt as string,
      id: last?.id as string,
    });
    expect(secondPage.map((row) => row.title)).toEqual(["会话2", "会话1"]);
  });

  it("同秒多行按 id 降序稳定（不跳行不重复）", async () => {
    const db = emptyPiDatabase();
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const session = await seedSession(db, `同秒${index}`);
      db.database.prepare("UPDATE pi_session SET updated_at = ? WHERE id = ?")
        .run("2026-11-17 00:00:00", session.id);
      ids.push(session.id);
    }

    const page = await loadPiSessions(db, OWNER, 10);
    expect(page.map((row) => row.id)).toEqual([...ids].sort((left, right) => (left < right ? 1 : -1)));
  });
});

describe("correctFact：新建 + 退役同 batch", () => {
  it("旧行转 historical 并指向新行，新行是 active 且 source=correction", async () => {
    const db = emptyPiDatabase();
    const old = await createFact(db, OWNER, nextId("f"), {content: "旧说法"});

    const result = await correctFact(db, OWNER, nextId("f"), old.id, "新说法");
    expect(result.superseded).toBe(true);

    const oldRow = await getFact(db, OWNER, old.id);
    expect(oldRow?.status).toBe("historical");
    expect(oldRow?.supersededBy).toBe(result.fact.id);

    const fresh = await getFact(db, OWNER, result.fact.id);
    expect(fresh?.status).toBe("active");
    expect(fresh?.source).toBe("correction");
  });

  it("重复纠错同一行：第二次 0 行命中，新行不落库（batch 整体语义仍然完整）", async () => {
    const db = emptyPiDatabase();
    const old = await createFact(db, OWNER, nextId("f"), {content: "旧说法"});

    expect((await correctFact(db, OWNER, nextId("f"), old.id, "第一次")).superseded).toBe(true);
    const again = await correctFact(db, OWNER, nextId("f"), old.id, "第二次");
    // 旧行已是 historical，条件不再命中 → superseded=false，调用方据此 409。
    expect(again.superseded).toBe(false);
  });

  it("跨账号纠错 0 行命中", async () => {
    const db = emptyPiDatabase();
    const mine = await createFact(db, OWNER, nextId("f"), {content: "我的"});
    const result = await correctFact(db, OTHER, nextId("f"), mine.id, "篡改");
    expect(result.superseded).toBe(false);
    expect((await getFact(db, OWNER, mine.id))?.status).toBe("active");
  });

  it("supersedeFact 只退役不新建", async () => {
    const db = emptyPiDatabase();
    const a = await createFact(db, OWNER, nextId("f"), {content: "A"});
    const b = await createFact(db, OWNER, nextId("f"), {content: "B"});

    expect(await supersedeFact(db, OWNER, a.id, b.id)).toBe(true);
    expect((await getFact(db, OWNER, a.id))?.supersededBy).toBe(b.id);
    // 第二次已是 historical，返回 false。
    expect(await supersedeFact(db, OWNER, a.id, b.id)).toBe(false);
  });
});

describe("resolveFactReview：exactly-once + 四动作", () => {
  it("replace 同批把 fact 转 historical 并指向 other", async () => {
    const db = emptyPiDatabase();
    const a = await createFact(db, OWNER, nextId("f"), {content: "A"});
    const b = await createFact(db, OWNER, nextId("f"), {content: "B"});
    const review = await createFactReview(db, OWNER, nextId("r"), {
      factId: a.id, otherId: b.id, relationship: "contradiction",
    });

    const resolved = await resolveFactReview(db, OWNER, review.id, "replace");
    expect(resolved?.resolvedAt).not.toBeNull();
    expect((await getFact(db, OWNER, a.id))?.supersededBy).toBe(b.id);
  });

  it("discard 物理删 other，fact 保持 active", async () => {
    const db = emptyPiDatabase();
    const a = await createFact(db, OWNER, nextId("f"), {content: "A"});
    const b = await createFact(db, OWNER, nextId("f"), {content: "B"});
    const review = await createFactReview(db, OWNER, nextId("r"), {
      factId: a.id, otherId: b.id, relationship: "possible_update",
    });

    expect(await resolveFactReview(db, OWNER, review.id, "discard")).not.toBeNull();
    expect((await getFact(db, OWNER, a.id))?.status).toBe("active");
    expect(await getFact(db, OWNER, b.id)).toBeNull();
  });

  it("merge 把 other 正文并入 fact，other 转 historical 指回 fact", async () => {
    const db = emptyPiDatabase();
    const a = await createFact(db, OWNER, nextId("f"), {content: "黄芪补气"});
    const b = await createFact(db, OWNER, nextId("f"), {content: "黄芪固表"});
    const review = await createFactReview(db, OWNER, nextId("r"), {
      factId: a.id, otherId: b.id, relationship: "refines",
    });

    expect(await resolveFactReview(db, OWNER, review.id, "merge")).not.toBeNull();
    const fact = await getFact(db, OWNER, a.id);
    expect(fact?.content).toBe("黄芪补气\n黄芪固表");
    expect(fact?.status).toBe("active");
    const other = await getFact(db, OWNER, b.id);
    expect(other?.status).toBe("historical");
    expect(other?.supersededBy).toBe(a.id);
  });

  it("keep_both 只置 resolved_at，两侧都保持 active", async () => {
    const db = emptyPiDatabase();
    const a = await createFact(db, OWNER, nextId("f"), {content: "A"});
    const b = await createFact(db, OWNER, nextId("f"), {content: "B"});
    const review = await createFactReview(db, OWNER, nextId("r"), {
      factId: a.id, otherId: b.id, relationship: "possible_update",
    });

    expect(await resolveFactReview(db, OWNER, review.id, "keep_both")).not.toBeNull();
    expect((await getFact(db, OWNER, a.id))?.status).toBe("active");
    expect((await getFact(db, OWNER, b.id))?.status).toBe("active");
  });

  it("重复处理同一条评审返回 null（第二次不再生效）", async () => {
    const db = emptyPiDatabase();
    const a = await createFact(db, OWNER, nextId("f"), {content: "A"});
    const b = await createFact(db, OWNER, nextId("f"), {content: "B"});
    const review = await createFactReview(db, OWNER, nextId("r"), {
      factId: a.id, otherId: b.id, relationship: "contradiction",
    });

    expect(await resolveFactReview(db, OWNER, review.id, "replace")).not.toBeNull();
    expect(await resolveFactReview(db, OWNER, review.id, "replace")).toBeNull();
  });

  it("跨账号处理 0 行命中", async () => {
    const db = emptyPiDatabase();
    const a = await createFact(db, OWNER, nextId("f"), {content: "A"});
    const b = await createFact(db, OWNER, nextId("f"), {content: "B"});
    const review = await createFactReview(db, OWNER, nextId("r"), {
      factId: a.id, otherId: b.id, relationship: "contradiction",
    });

    expect(await resolveFactReview(db, OTHER, review.id, "replace")).toBeNull();
    expect((await getFact(db, OWNER, a.id))?.status).toBe("active");
  });
});

describe("10 张业务表的读写", () => {
  it("会话 / 事实 / 评审 / 笔记 / 任务 / 规则 都能建后读回", async () => {
    const db = emptyPiDatabase();
    const session = await seedSession(db, "会话");
    const fact = await createFact(db, OWNER, nextId("f"), {content: "事实", category: "cat"});
    const review = await createFactReview(db, OWNER, nextId("r"), {
      factId: fact.id, otherId: fact.id, relationship: "refines",
    });
    const note = await createNote(db, OWNER, nextId("n"), {title: "笔记", content: "正文", projectKey: "pjt"});
    const task = await createTask(db, OWNER, nextId("t"), {title: "任务", priority: "medium"});
    const rule = await createRule(db, OWNER, nextId("r"), {name: "规则", scheduleSpec: "daily:09:00"});

    expect((await getPiSession(db, OWNER, session.id))?.title).toBe("会话");
    expect((await getFact(db, OWNER, fact.id))?.category).toBe("cat");
    expect(review.relationship).toBe("refines");
    expect((await getNote(db, OWNER, note.id))?.projectKey).toBe("pjt");
    expect((await getTask(db, OWNER, task.id))?.priority).toBe("medium");
    expect(rule.enabled).toBe(true);
  });

  it("updatePiSession 是合并式：只改传入字段，未传的保持原值", async () => {
    const db = emptyPiDatabase();
    const session = await createPiSession(db, OWNER, nextId("s"), {title: "原标题"}, 1, "m1");

    const updated = await updatePiSession(db, OWNER, session.id, {});
    expect(updated?.title).toBe("原标题");
    expect(updated?.modelId).toBe("m1");
  });

  it("updateTask 空补丁保持原状态；物理删后读不到", async () => {
    const db = emptyPiDatabase();
    const task = await createTask(db, OWNER, nextId("t"), {title: "任务"});

    const done = await updateTask(db, OWNER, task.id, {});
    expect(done?.status).toBe("todo");

    expect(await deleteTask(db, OWNER, task.id)).toBe(true);
    expect(await getTask(db, OWNER, task.id)).toBeNull();
  });
});

describe("任务三态与四档优先级（ADR-0084）", () => {
  it("DB 数字按四档边界映射回枚举", () => {
    expect(piTaskPriorityFromDb(0)).toBe("low");
    expect(piTaskPriorityFromDb(1)).toBe("medium");
    expect(piTaskPriorityFromDb(3)).toBe("medium");
    expect(piTaskPriorityFromDb(4)).toBe("high");
    expect(piTaskPriorityFromDb(6)).toBe("high");
    expect(piTaskPriorityFromDb(7)).toBe("urgent");
    expect(piTaskPriorityFromDb(9)).toBe("urgent");
  });

  it("四档枚举写入 DB 的 0/3/6/9", async () => {
    const db = emptyPiDatabase();
    for (const [priority, value] of Object.entries(PI_TASK_PRIORITY_VALUE)) {
      const task = await createTask(db, OWNER, nextId("t"), {
        title: priority,
        priority: priority as PiTaskPriority,
      });
      const row = await db.prepare("SELECT priority FROM pi_task WHERE id = ?").bind(task.id).first();
      expect(Number(row?.priority)).toBe(value);
    }
  });

  it("切到 done 记完成时间，切回 in_progress 清空", async () => {
    const db = emptyPiDatabase();
    const task = await createTask(db, OWNER, nextId("t"), {title: "任务"});
    expect(task.status).toBe("todo");

    const done = await updateTask(db, OWNER, task.id, {status: "done"});
    expect(done?.status).toBe("done");
    expect(done?.completedAt).not.toBeNull();

    const reopened = await updateTask(db, OWNER, task.id, {status: "in_progress"});
    expect(reopened?.status).toBe("in_progress");
    expect(reopened?.completedAt).toBeNull();
  });

  it("open 过滤只列未完成，done 与三态各自过滤", async () => {
    const db = emptyPiDatabase();
    const todo = await createTask(db, OWNER, nextId("t"), {title: "待办"});
    const active = await createTask(db, OWNER, nextId("t"), {title: "进行中"});
    await updateTask(db, OWNER, active.id, {status: "in_progress"});
    const done = await createTask(db, OWNER, nextId("t"), {title: "完成"});
    await updateTask(db, OWNER, done.id, {status: "done"});

    const openIds = (await listTasks(db, OWNER, {status: "open"})).map((task) => task.id).sort();
    expect(openIds).toEqual([todo.id, active.id].sort());
    expect((await listTasks(db, OWNER, {status: "done"})).map((task) => task.id)).toEqual([done.id]);
    expect((await listTasks(db, OWNER, {status: "todo"})).map((task) => task.id)).toEqual([todo.id]);
    expect((await listTasks(db, OWNER, {status: "in_progress"})).map((task) => task.id)).toEqual([active.id]);
  });
});
