/**
 * 时间格式统一（ADR-0088）。
 *
 * 三件事必须有确定答案，否则「统一」只是口号：
 * 1. 5 种存量写法（`T19` / `ISO` / `T23` / 毫秒 / 秒）经 `toInstant` 是否都落到
 *    同一个时刻上——**不带时区标记的写法必须按 UTC 解释**（这条是最容易错的：
 *    `new Date("2026-11-22T03:41:23")` 在非 UTC 运行时会偏一个时区）；
 * 2. 迁移 0212 的表达式与 `dbTimeToIsoSql()` / `dbTimeToT19Sql()` 是否**逐字同源**，
 *    并在真库上把混存值收成目标格式（SQL 文件无法在运行时 import，只能读文件比对
 *    + 内存库实跑）；
 * 3. 写库时间只有一份实现——7 份重复的 `nowIso` 不能再长回来。
 */

import {readFile} from "node:fs/promises";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";

import {describe, expect, it} from "vitest";

import {formatAdminDbDateTime} from "@/client/admin-date-format";
import {
  DB_TIME_LENGTH,
  MIXED_TIME_COLUMNS,
  dbTimeToIsoSql,
  dbTimeToT19Sql,
  nowIso,
  toDayKey,
  toEpochMs,
  toIso,
  toInstant,
} from "@/shared/DateTime";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const MIGRATION_NAME = "0212_data_normalize_mixed_time_columns.sql";

async function migrationSql(): Promise<string> {
  return readFile(path.join(repositoryRoot, "migrations", MIGRATION_NAME), "utf8");
}

/** 迁移里 10 列所在的 6 张表，只为跑 UPDATE 建最小 schema。 */
function createDatabase(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE settings (
      category TEXT PRIMARY KEY,
      created_at TIMESTAMP,
      updated_at TIMESTAMP
    );
    CREATE TABLE channels (id TEXT PRIMARY KEY, created_at TIMESTAMP, updated_at TIMESTAMP);
    CREATE TABLE pages (id TEXT PRIMARY KEY, created_at TIMESTAMP, updated_at TIMESTAMP);
    CREATE TABLE auth_session ("id" TEXT PRIMARY KEY, "createdAt" DATE);
    CREATE TABLE auth_account ("id" TEXT PRIMARY KEY, "createdAt" DATE, "updatedAt" DATE);
    CREATE TABLE ext_content_audit (id TEXT PRIMARY KEY, created_at TIMESTAMP);
  `);
  return database;
}

function readColumn(
  database: DatabaseSync,
  table: string,
  column: string,
): string {
  const row = database.prepare(`SELECT "${column}" AS value FROM ${table}`).get();
  return String(row?.["value"] ?? "");
}

const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const T19_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u;

describe("toIso / nowIso（本项目域的写库格式）", () => {
  it("产 19 字符、空格分隔的 UTC 串", () => {
    const value = toIso(new Date("2026-11-22T03:41:23.987Z"));
    expect(value).toBe("2026-11-22 03:41:23");
    expect(value).toHaveLength(DB_TIME_LENGTH);
  });

  it("nowIso 与 toIso(new Date()) 同形，长度恒为 19", () => {
    expect(nowIso()).toHaveLength(DB_TIME_LENGTH);
    expect(nowIso()).toMatch(T19_PATTERN);
  });
});

describe("toInstant：5 种存量写法解析到同一时刻", () => {
  const expected = "2026-10-17T07:05:00.639Z";

  it("Date 对象原样转 ISO", () => {
    expect(toInstant(new Date(expected))).toBe(expected);
  });

  it("ISO 串保持不变", () => {
    expect(toInstant(expected)).toBe(expected);
  });

  it("T23（空格 + 毫秒）按 UTC 解析", () => {
    expect(toInstant("2026-10-17 07:05:00.639")).toBe(expected);
  });

  it("T19（空格、秒精度）按 UTC 解析，不当本地时间", () => {
    expect(toInstant("2026-10-17 07:05:00")).toBe("2026-10-17T07:05:00.000Z");
  });

  it("有 T 但无时区后缀，同样按 UTC 解析", () => {
    expect(toInstant("2026-10-17T07:05:00")).toBe("2026-10-17T07:05:00.000Z");
    expect(toInstant("2026-10-17T07:05:00.639")).toBe(expected);
  });

  it("显式带偏移的写法按偏移换算，不补 Z", () => {
    expect(toInstant("2026-10-17T15:05:00.639+08:00")).toBe(expected);
    expect(toInstant("2026-10-17T15:05:00+08:00")).toBe("2026-10-17T07:05:00.000Z");
  });

  it("13 位毫秒整数与它的字符串形态等价", () => {
    const ms = Date.parse(expected);
    expect(toInstant(ms)).toBe(expected);
    expect(toInstant(String(ms))).toBe(expected);
  });

  it("10 位秒整数按秒放大，不按毫秒误读", () => {
    expect(toInstant(1_000_000_000)).toBe("2001-09-09T01:46:40.000Z");
  });

  it("null / 空串 / 不可解析一律 null，不抛错", () => {
    for (const value of [null, undefined, "", "   ", "not-a-date", "TBD"]) {
      expect(toInstant(value)).toBeNull();
    }
  });
});

describe("toEpochMs（跨域算时间差用）", () => {
  it("三种写法给同一个毫秒数", () => {
    const ms = Date.parse("2026-10-17T07:05:00.639Z");
    expect(toEpochMs("2026-10-17 07:05:00.639")).toBe(ms);
    expect(toEpochMs("2026-10-17T07:05:00.639Z")).toBe(ms);
    expect(toEpochMs(ms)).toBe(ms);
  });

  it("不可解析返回 null", () => {
    expect(toEpochMs("")).toBeNull();
    expect(toEpochMs(null)).toBeNull();
  });
});

describe("日聚合键（例外①）", () => {
  it("toDayKey 取 UTC 日期，10 字符", () => {
    expect(toDayKey(new Date("2026-11-22T23:59:59.999Z"))).toBe("2026-11-22");
    expect(toDayKey(new Date("2026-11-22T00:00:00.000Z"))).toBe("2026-11-22");
  });
});

describe("SQL 表达式的入参校验", () => {
  it("非法列名直接抛（列名会拼进 SQL）", () => {
    expect(() => dbTimeToIsoSql('x"; DROP TABLE t; --')).toThrow(/invalid column name/u);
    expect(() => dbTimeToT19Sql('x"; DROP TABLE t; --')).toThrow(/invalid column name/u);
  });
});

describe("迁移 0212 与 TS 常量同源", () => {
  it("每个混存列在迁移文件里的表达式与对应目标格式的函数逐字相同", async () => {
    const source = await migrationSql();
    expect(MIXED_TIME_COLUMNS).toHaveLength(10);
    for (const {column, target} of MIXED_TIME_COLUMNS) {
      const expected = target === "iso" ? dbTimeToIsoSql(column) : dbTimeToT19Sql(column);
      expect(source, `${column} → ${target}`).toContain(expected);
    }
  });

  it("文件名合规（NNNN_data_<desc>.sql）且带 rollback 块", async () => {
    expect(MIGRATION_NAME).toMatch(/^\d{4}_data_[a-z0-9_]+\.sql$/u);
    expect(await migrationSql()).toContain("-- rollback:");
  });

  it("注释里引用 ADR-0088（check-adr 扫 migrations 的注释）", async () => {
    expect(await migrationSql()).toContain("ADR-0088");
  });
});

describe("单一入口：写库时间只有一份实现", () => {
  it("6 个 store 与 pi/store 不再定义本地 nowIso / toIso", async () => {
    const stores = [
      "src/server/book-chapter/store.ts",
      "src/server/book-info/store.ts",
      "src/server/fang-yao/store.ts",
      "src/server/ming-ci/store.ts",
      "src/server/yao-alia/store.ts",
      "src/server/zhong-yao/store.ts",
      "src/server/pi/store.ts",
    ];
    for (const relative of stores) {
      const source = await readFile(path.join(repositoryRoot, relative), "utf8");
      expect(source, relative).not.toContain("function nowIso(");
      expect(source, relative).not.toContain("function toIso(");
    }
  });
});

describe("迁移 0212 在真库上把混存收成目标格式", () => {
  it("10 个列归一后各自只剩目标格式，时刻不变", async () => {
    const source = await migrationSql();
    const database = createDatabase();
    const millis = 1_793_367_025_823;

    database.exec(`
      INSERT INTO settings (category, created_at, updated_at)
        VALUES ('webGlobalSettings', '2026-11-22 03:41:23', ${millis});
      INSERT INTO channels (id, created_at, updated_at)
        VALUES ('c1', '2026-11-22T03:41:23.000Z', '2026-10-17 07:05:00.639');
      INSERT INTO pages (id, created_at, updated_at)
        VALUES ('p1', '2026-11-22 03:41:23', '2026-11-22T03:41:23.000Z');
      INSERT INTO auth_session (id, "createdAt") VALUES ('s1', '2026-10-17 07:05:00.639');
      INSERT INTO auth_account (id, "createdAt", "updatedAt")
        VALUES ('a1', '2026-11-22 03:41:23', ${millis});
      INSERT INTO ext_content_audit (id, created_at) VALUES ('e1', ${millis});
    `);

    database.exec(source);

    for (const {table, column, target} of MIXED_TIME_COLUMNS) {
      const pattern = target === "iso" ? ISO_PATTERN : T19_PATTERN;
      expect(readColumn(database, table, column), `${table}.${column}`).toMatch(pattern);
    }

    // 值本身不能漂：混合写法都指向同一个时刻。
    expect(readColumn(database, "settings", "created_at")).toBe("2026-11-22T03:41:23.000Z");
    expect(readColumn(database, "settings", "updated_at")).toBe(
      new Date(millis).toISOString(),
    );
    expect(readColumn(database, "channels", "updated_at")).toBe("2026-10-17T07:05:00.639Z");
    expect(readColumn(database, "auth_account", "updatedAt")).toBe(
      new Date(millis).toISOString(),
    );
    // 本项目域目标 T19：毫秒要落成同一时刻的 19 字符写法。
    expect(readColumn(database, "ext_content_audit", "created_at")).toBe(
      toIso(new Date(millis)),
    );
    database.close();
  });

  it("重跑是恒等变换（10 个列逐个比对）", async () => {
    const source = await migrationSql();
    const database = createDatabase();
    const millis = 1_793_367_025_823;
    database.exec(`
      INSERT INTO settings (category, created_at, updated_at)
        VALUES ('x', '2026-11-22 03:41:23', ${millis});
      INSERT INTO channels (id, created_at, updated_at)
        VALUES ('c1', '2026-11-22T03:41:23.000Z', '2026-10-17 07:05:00.639');
      INSERT INTO pages (id, created_at, updated_at)
        VALUES ('p1', '2026-11-22 03:41:23', '2026-11-22T03:41:23.000Z');
      INSERT INTO auth_session (id, "createdAt") VALUES ('s1', '2026-10-17 07:05:00.639');
      INSERT INTO auth_account (id, "createdAt", "updatedAt")
        VALUES ('a1', '2026-11-22 03:41:23', ${millis});
      INSERT INTO ext_content_audit (id, created_at) VALUES ('e1', ${millis});
    `);
    database.exec(source);
    const once = MIXED_TIME_COLUMNS.map(({table, column}) =>
      readColumn(database, table, column),
    );
    database.exec(source);
    const twice = MIXED_TIME_COLUMNS.map(({table, column}) =>
      readColumn(database, table, column),
    );
    expect(twice).toEqual(once);
    database.close();
  });
});

describe("显示层：存储写法不泄漏到界面（ADR-0088 D3）", () => {
  it("同一时刻的 `T19` 与 `ISO` 渲染出同一串", () => {
    const viaT19 = formatAdminDbDateTime("2026-11-22 03:41:23");
    const viaIso = formatAdminDbDateTime("2026-11-22T03:41:23.000Z");
    const viaT23 = formatAdminDbDateTime("2026-11-22 03:41:23.000");
    expect(viaT19).not.toBe("");
    expect(viaIso).toBe(viaT19);
    expect(viaT23).toBe(viaT19);
  });

  it("`T19` 不被当成本地时区（vitest 已锁 TZ=UTC，输出即 UTC 时刻）", () => {
    expect(formatAdminDbDateTime("2026-11-22 03:41:23")).toBe("2026-11-22 03:41:23");
  });

  it("`ISO` 的毫秒与 `Z` 不进界面", () => {
    const text = formatAdminDbDateTime("2026-11-22T03:41:23.987Z");
    expect(text).toBe("2026-11-22 03:41:23");
    expect(text).not.toContain("Z");
    expect(text).not.toContain("987");
  });

  it("空值与不可解析返回空串，不回落到原始串", () => {
    expect(formatAdminDbDateTime(null)).toBe("");
    expect(formatAdminDbDateTime(undefined)).toBe("");
    expect(formatAdminDbDateTime("")).toBe("");
    expect(formatAdminDbDateTime("not-a-time")).toBe("");
  });

  it("固定 24 小时制、不随 locale 变（无 AM/PM、无斜杠）", () => {
    const text = formatAdminDbDateTime("2026-11-22T13:05:09.000Z");
    expect(text).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u);
    expect(text).not.toMatch(/AM|PM|上午|下午/u);
    expect(text).not.toContain("/");
  });
});
