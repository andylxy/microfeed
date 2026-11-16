/**
 * 用量窗口的取数与空态（T05）。
 *
 * 钉住两件容易写错的事：
 * 1. 窗口固定 7 天、升序、缺日补 0，且 `today` 一定在末位；
 * 2. 只有「整个窗口一条记录都没有」才 404。今天没记录但昨天有记录时仍返回 200，
 *    否则一条 404 会把「近 7 天」整段吞掉。
 */

import {afterEach, describe, expect, it, vi} from "vitest";

import {AppError} from "@/shared/errors";
import {getPiUsageHandler} from "@/server/pi/handlers";
import {prepareUsage, utcDay} from "@/server/pi/store";
import {emptyPiDatabase, type PiSqliteDb} from "./support/pi-sqlite-db";

const OWNER = "u1";

/** 固定「现在」为 2026-11-17 03:00:00 UTC，窗口是 11-11 … 11-17。 */
function freezeNow(): void {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-17T03:00:00Z"));
}

function seedUsage(db: PiSqliteDb, day: string, toolCalls: number): void {
  db.database.prepare(
    "INSERT INTO pi_usage_daily (day, owner_user_id, tool_calls) VALUES (?, ?, ?)",
  ).run(day, OWNER, toolCalls);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("getPiUsageHandler", () => {
  it("窗口 7 天、升序、缺日补 0，today 在末位", async () => {
    freezeNow();
    const db = emptyPiDatabase();
    seedUsage(db, "2026-11-11", 2);
    seedUsage(db, "2026-11-17", 5);

    const board = await getPiUsageHandler(db, OWNER);

    expect(board.days.map((day) => day.day)).toEqual([
      "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14",
      "2026-11-15", "2026-11-16", "2026-11-17",
    ]);
    expect(board.days.map((day) => day.toolCalls)).toEqual([2, 0, 0, 0, 0, 0, 5]);
    expect(board.today.day).toBe("2026-11-17");
    expect(board.today.toolCalls).toBe(5);
  });

  it("今天没记录但昨天有 → 仍返回 200，今天按 0 展示", async () => {
    freezeNow();
    const db = emptyPiDatabase();
    seedUsage(db, "2026-11-16", 4);

    const board = await getPiUsageHandler(db, OWNER);

    expect(board.today.toolCalls).toBe(0);
    expect(board.days.find((day) => day.day === "2026-11-16")?.toolCalls).toBe(4);
  });

  it("整个窗口无记录 → 404 usageMissing", async () => {
    freezeNow();
    const db = emptyPiDatabase();

    await expect(getPiUsageHandler(db, OWNER)).rejects.toBeInstanceOf(AppError);
    await expect(getPiUsageHandler(db, OWNER)).rejects.toMatchObject({
      i18nKey: "errors.pi.usageMissing",
      status: 404,
    });
  });

  it("窗口外的记录不计入（7 天前的行不出现）", async () => {
    freezeNow();
    const db = emptyPiDatabase();
    seedUsage(db, "2026-11-10", 9);
    seedUsage(db, "2026-11-17", 1);

    const board = await getPiUsageHandler(db, OWNER);

    expect(board.days).toHaveLength(7);
    expect(board.days.some((day) => day.day === "2026-11-10")).toBe(false);
  });
});

describe("prepareUsage 守卫", () => {
  it("守卫不成立时一条都不累加（并发第二次不该计数）", async () => {
    const db = emptyPiDatabase();
    const day = utcDay();
    await prepareUsage(db, OWNER, {toolCalls: 1}, {day}).run();

    await prepareUsage(db, OWNER, {toolCalls: 1}, {
      day,
      guard: {sql: "EXISTS (SELECT 1 FROM pi_usage_daily WHERE day = ? AND owner_user_id = ?)",
        binds: [day, "someone-else"]},
    }).run();

    const row = db.database.prepare(
      "SELECT tool_calls FROM pi_usage_daily WHERE day = ? AND owner_user_id = ?",
    ).get(day, OWNER);
    expect(row).toEqual({tool_calls: 1});
  });

  it("守卫成立时按增量累加（同日多写合并成一行）", async () => {
    const db = emptyPiDatabase();
    const day = utcDay();
    const guard = {
      sql: "EXISTS (SELECT 1 FROM pi_usage_daily WHERE day = ? AND owner_user_id = ?)",
      binds: [day, OWNER],
    };
    await prepareUsage(db, OWNER, {toolCalls: 1, aiRequests: 2}, {day}).run();
    await prepareUsage(db, OWNER, {toolCalls: 1}, {day, guard}).run();

    const row = db.database.prepare(
      "SELECT ai_requests, tool_calls FROM pi_usage_daily WHERE day = ? AND owner_user_id = ?",
    ).get(day, OWNER);
    expect(row).toEqual({ai_requests: 2, tool_calls: 2});
  });
});
