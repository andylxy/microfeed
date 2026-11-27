// tests/unit/support/pi-sqlite-db.ts
//
// `PiDb` 端口的 `node:sqlite` 替身。
//
// 不复用 `./sqlite-statement` 的原因：Pi 模块的写路径要判 `meta.changes`
// （「0 行 = 这次认领失败」是其并发正确性的唯一依据），而共用替身的 `run()`
// 不返回 `meta`。这里补上 `meta.changes` 与 `batch`（逐条执行、遇错回滚），
// 语义与 D1 一致。

import {readFileSync} from "node:fs";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";

import type {
  PiDb,
  PiDbPreparedStatement,
  PiDbRunResult,
} from "@/server/pi/types";

const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));
const MIGRATIONS = [
  "0203_seed_pi.sql",
  "0204_seed_pi_facts_notes.sql",
  "0205_schema_pi_tasks_rules.sql",
  "0211_schema_pi_notification.sql",
  // 0214 只有一条 `CREATE UNIQUE INDEX pi_task_idempotency`（ext3 幂等键）。
  // 必须进单测库：否则「同规则同周期只建一条任务」只验到应用层先查后插，
  // DB 级硬幂等（ADR-0090 D2）完全没被测到。
  "0214_schema_pi_executor_idempotency.sql",
  // 0219 建 pi_agent_preset（ADR-0096）；同文件里的权限码 INSERT 不被 piDdl() 抽取。
  "0219_schema_pi_agent_preset.sql",
  // 0221 建默认标记唯一索引（ADR-0098）；同文件的 7 条 ALTER 在 emptyPiDatabase() 里补。
  "0221_schema_pi_agent_default.sql",
  // 0223 建共享底座人设单行表（ADR-0100）；纯 CREATE TABLE，无 ALTER/INSERT。
  "0223_schema_pi_agent_base_persona.sql",
  // 0225 建工具全局启停表（用户 2026-11-26）；纯 CREATE TABLE，无 ALTER/INSERT。
  "0225_schema_pi_tool_registry.sql",
];

/** 从迁移文件里抽出 `pi_*` 的建表语句（跳过虚拟表与触发器）。 */
function piTableDdl(): string[] {
  const statements: string[] = [];
  for (const name of MIGRATIONS) {
    const sql = readFileSync(join(repositoryRoot, "migrations", name), "utf8")
      .replaceAll(/--[^\n]*/gu, " ");
    for (const match of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(pi_\w+)[\s\S]*?\);/gu)) {
      statements.push(match[0]);
    }
  }
  return statements;
}

/**
 * 抽出建索引语句，**必须排在全部 `ALTER TABLE ... ADD COLUMN` 之后执行**。
 *
 * 真实迁移是按文件号顺序逐条跑 `ALTER` 再建索引的，而这里是把所有文件的 DDL 摊平后
 * 一次性执行，摊平会丢掉「ALTER 加列在前」这个先后关系。0221 就是反例：它的
 * `CREATE UNIQUE INDEX pi_agent_preset_default_key ON pi_agent_preset (default_key)`
 * 引用的 `default_key` 由同一文件第 29 行的 ALTER 添加，摊平后索引先跑就会
 * `no such column: default_key`，连带所有用 `emptyPiDatabase()` 的用例开局即挂。
 */
function piIndexDdl(): string[] {
  const statements: string[] = [];
  for (const name of MIGRATIONS) {
    const sql = readFileSync(join(repositoryRoot, "migrations", name), "utf8")
      .replaceAll(/--[^\n]*/gu, " ");
    for (const match of sql.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)\s+ON\s+(pi_\w+)[\s\S]*?;/gu)) {
      statements.push(match[0]);
    }
  }
  return statements;
}

class PiSqliteStatement implements PiDbPreparedStatement {
  constructor(
    private readonly database: DatabaseSync,
    private readonly query: string,
  ) {}

  private values: unknown[] = [];

  bind(...values: unknown[]): PiDbPreparedStatement {
    this.values = values;
    return this;
  }

  async all(): Promise<{results: Record<string, unknown>[]; success: boolean}> {
    const statement = this.database.prepare(this.query);
    return {
      results: statement.all(...(this.values as never[])) as Record<string, unknown>[],
      success: true,
    };
  }

  async first(): Promise<Record<string, unknown> | null> {
    const statement = this.database.prepare(this.query);
    return (statement.get(...(this.values as never[])) as Record<string, unknown> | undefined) ?? null;
  }

  async run(): Promise<PiDbRunResult> {
    const statement = this.database.prepare(this.query);
    const info = statement.run(...(this.values as never[]));
    return {success: true, meta: {changes: Number(info.changes)}};
  }

  /** `batch` 用：同一条语句同步执行，返回 changes。 */
  runInBatch(): PiDbRunResult {
    const statement = this.database.prepare(this.query);
    const info = statement.run(...(this.values as never[]));
    return {success: true, meta: {changes: Number(info.changes)}};
  }
}

export class PiSqliteDb implements PiDb {
  readonly database: DatabaseSync;

  constructor(database: DatabaseSync = new DatabaseSync(":memory:")) {
    this.database = database;
  }

  prepare(query: string): PiDbPreparedStatement {
    return new PiSqliteStatement(this.database, query);
  }

  /** 逐条执行；任一步抛错整批回滚，与 D1 batch 的事务语义一致。 */
  async batch(statements: PiDbPreparedStatement[]): Promise<PiDbRunResult[]> {
    this.database.exec("BEGIN");
    try {
      const results = statements.map((statement) => {
        if (!(statement instanceof PiSqliteStatement)) {
          throw new Error("pi sqlite: unexpected statement implementation");
        }
        return statement.runInBatch();
      });
      this.database.exec("COMMIT");
      return results;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}

/** 建好 0204 / 0205 / 0211 全部 `pi_*` 表与索引，并叠加 0208 两列 + 0211 一列的空库。 */
export function emptyPiDatabase(): PiSqliteDb {
  const db = new PiSqliteDb();
  for (const statement of piTableDdl()) db.database.exec(statement);
  // 审计列表 LEFT JOIN auth_user 取操作人（ADR-0095 D2）。真实表在上游 0001 建，
  // 这里只补取名字用到的三列，够验 name → email → id 的回落链。
  db.database.exec(
    "CREATE TABLE IF NOT EXISTS auth_user (id TEXT PRIMARY KEY, name TEXT, email TEXT)",
  );
  // piDdl() 只抽 CREATE TABLE，不含 ALTER；0208 的两列在这里补上，
  // 与真实迁移后的表结构一致（api_key_cipher / api_key_hint）。
  db.database.exec("ALTER TABLE pi_ai_provider ADD COLUMN api_key_cipher TEXT");
  db.database.exec("ALTER TABLE pi_ai_provider ADD COLUMN api_key_hint TEXT");
  // 0211 的 ALTER（pi_rule.last_status）：piDdl() 只抽 CREATE，补在这里与真库一致。
  db.database.exec("ALTER TABLE pi_rule ADD COLUMN last_status TEXT");
  // 0217 的 ALTER（ADR-0094）：pi_task.start_at / task_type，同样补在这里。
  db.database.exec("ALTER TABLE pi_task ADD COLUMN start_at TEXT");
  db.database.exec("ALTER TABLE pi_task ADD COLUMN task_type TEXT NOT NULL DEFAULT 'normal'");
  // 0221 的 ALTER（ADR-0098）：预设的全局默认标记 + 会话身份的 5 个专用列。
  // 唯一索引由 piDdl() 从迁移文件里抽出来建，这里只补 piDdl() 抽不到的 ADD COLUMN。
  db.database.exec("ALTER TABLE pi_agent_preset ADD COLUMN default_key TEXT");
  db.database.exec("ALTER TABLE pi_session ADD COLUMN agent_preset_id TEXT");
  db.database.exec("ALTER TABLE pi_session ADD COLUMN agent_preset_name TEXT");
  db.database.exec("ALTER TABLE pi_session ADD COLUMN agent_from_preset_id TEXT");
  db.database.exec("ALTER TABLE pi_session ADD COLUMN agent_from_preset_name TEXT");
  db.database.exec("ALTER TABLE pi_session ADD COLUMN agent_switched_at TEXT");
  // 0222 的 ALTER（ADR-0099）：默认助手行的工具作用域。默认行由迁移插入，
  // 单测库不预置——需要默认行的用例自己插一条，避免测试依赖迁移的执行顺序。
  db.database.exec(
    "ALTER TABLE pi_agent_preset ADD COLUMN tool_scope TEXT NOT NULL DEFAULT 'custom'",
  );
  // 0229 的 ALTER（ADR-0102）：工具表的密钥密文 + 末四位 hint。
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN api_key_cipher TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN api_key_hint TEXT");
  // 0230 的 ALTER（ADR-0103）：工具表 url + header 值密文 + ext1-10 兜底槽。
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN base_url TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN headers_cipher TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN ext1 TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN ext2 TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN ext3 TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN ext4 TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN ext5 TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN ext6 TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN ext7 TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN ext8 TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN ext9 TEXT");
  db.database.exec("ALTER TABLE pi_tool_registry ADD COLUMN ext10 TEXT");
  // 建索引统一放最后：索引可能引用上面 ALTER 才加出来的列（0221 的
  // pi_agent_preset_default_key 依赖 default_key），先建会 no such column。
  for (const statement of piIndexDdl()) db.database.exec(statement);
  return db;
}
