/**
 * `pi_tool_registry` 数据完整性同步：22 个工具一行不缺、四类配置字段无 NULL。
 *
 * 用临时 SQLite 文件跑真实脚本（不用 mock），覆盖缺行补齐、NULL 补齐、检查模式与幂等。
 */

import {DatabaseSync} from "node:sqlite";
import {mkdirSync, mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";

import {afterEach, beforeEach, describe, expect, it} from "vitest";

import {PI_TOOL_NAMES} from "@/server/pi/tools/registry";
import {findBusinessDbPath, syncPiToolRegistry} from "../../scripts/sync-pi-tool-config-db";

const SCHEMA = `
CREATE TABLE pi_tool_registry (
  name TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  api_key_cipher TEXT,
  api_key_hint TEXT,
  base_url TEXT,
  headers_cipher TEXT,
  ext1 TEXT, ext2 TEXT, ext3 TEXT, ext4 TEXT, ext5 TEXT,
  ext6 TEXT, ext7 TEXT, ext8 TEXT, ext9 TEXT, ext10 TEXT
);`;

let root: string;
let dbPath: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "pi-cfg-db-"));
  dbPath = path.join(root, "test.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  db.close();
});

afterEach(() => {
  rmSync(root, {recursive: true, force: true});
});

describe("syncPiToolRegistry", () => {
  it("空表补齐 22 行与 88 个配置字段", () => {
    const result = syncPiToolRegistry(dbPath);
    expect(result.rowsBefore).toBe(0);
    expect(result.rowsAfter).toBe(PI_TOOL_NAMES.length);
    expect(result.inserted).toBe(PI_TOOL_NAMES.length);
    expect(result.cellsFilled).toBe(PI_TOOL_NAMES.length * 4);
    const db = new DatabaseSync(dbPath, {readOnly: true});
    const rows = db.prepare("SELECT name, api_key_cipher, api_key_hint, base_url, headers_cipher FROM pi_tool_registry").all() as Record<string, unknown>[];
    expect(rows).toHaveLength(22);
    for (const row of rows) {
      expect(row["api_key_cipher"]).toBe("");
      expect(row["api_key_hint"]).toBe("");
      expect(row["base_url"]).toBe("");
      expect(row["headers_cipher"]).toBe("");
    }
    db.close();
  });

  it("检查模式只读报告缺口，不写库", () => {
    const result = syncPiToolRegistry(dbPath, true);
    expect(result.inserted).toBe(22);
    expect(result.cellsFilled).toBe(88);
    const db = new DatabaseSync(dbPath, {readOnly: true});
    const count = (db.prepare("SELECT COUNT(*) AS total FROM pi_tool_registry").get() as {total: number}).total;
    expect(count).toBe(0);
    db.close();
  });

  it("补齐后再跑是幂等的，残留名与孤立列按事实报告", () => {
    const db = new DatabaseSync(dbPath);
    db.prepare(
      "INSERT INTO pi_tool_registry (name, updated_at, base_url) VALUES (?, ?, NULL)",
    ).run("legacyTool", "2026-11-27T00:00:00Z");
    db.close();

    syncPiToolRegistry(dbPath);
    const second = syncPiToolRegistry(dbPath);
    expect(second.rowsBefore).toBe(23);
    expect(second.rowsAfter).toBe(23);
    expect(second.inserted).toBe(0);
    expect(second.cellsFilled).toBe(0);
    expect(second.unknownNames).toEqual(["legacyTool"]);
    expect(second.orphanColumns).toEqual([]);
  });

  it("findBusinessDbPath 按 d1_migrations 记录数选业务库，不按体积", () => {
    const persistTo = path.join(root, "local-state");
    const d1 = path.join(persistTo, "v3", "d1", "miniflare-D1DatabaseObject");
    mkdirSync(d1, {recursive: true});
    // 两个候选：big.sqlite 体积更大但 0 条迁移；business.sqlite 迁移更多。
    const bigPath = path.join(d1, "big.sqlite");
    const big = new DatabaseSync(bigPath);
    big.exec("CREATE TABLE d1_migrations (name TEXT PRIMARY KEY); CREATE TABLE padding (v TEXT);");
    big.prepare("INSERT INTO padding VALUES (?)").run("x".repeat(32000));
    big.close();
    const businessPath = path.join(d1, "business.sqlite");
    const business = new DatabaseSync(businessPath);
    business.exec("CREATE TABLE d1_migrations (name TEXT PRIMARY KEY);");
    for (let i = 0; i < 3; i += 1) {
      business.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(`000${i}_m.sql`);
    }
    business.close();
    expect(findBusinessDbPath(persistTo)).toBe(businessPath);
    // 候选中出现无 d1_migrations 表的库时 fast-fail，不静默把它当 0 条迁移处理。
    const brokenPath = path.join(d1, "broken.sqlite");
    const broken = new DatabaseSync(brokenPath);
    broken.exec("CREATE TABLE unrelated (v TEXT);");
    broken.close();
    expect(() => findBusinessDbPath(persistTo)).toThrow(/d1_migrations/u);
  });
});
