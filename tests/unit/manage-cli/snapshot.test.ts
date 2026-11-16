import {
  createHash} from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  truncate,
  writeFile,
  } from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";

import {afterEach,
  describe,
  expect,
  it,
  vi} from "vitest";

import {
  applicationTablesFromSqlite,
  assertClassifiedTables,
  assertSafeArchivePath,
  buildRestoreFinalizationSql,
  buildRestoreSql,
  createSnapshotArchive,
  extractSnapshotArchive,
  migrationIndexDefinitions,
  migrationIndexOperations,
  repositoryMigrations,
  type SnapshotManifest,
  SNAPSHOT_FORMAT,
  SNAPSHOT_TABLES,
  SNAPSHOT_VERSION,
  sha256File,
  validateAppliedMigrationPrefix,
  validateSnapshotMigrations,
  writeSnapshotManifest,
  } from "../../../manage-cli/lib/snapshot";
import {
  ADMIN_TYPEAHEAD_TRIGGER_PREFIX,
  ITEM_SEARCH_VIRTUAL_TABLE_PREFIXES,
} from "../../../src/shared/ItemSearchSql";
import {repositoryRoot} from "../../../manage-cli/lib/process";
import {
} from "../../../manage-cli/commands";
import {
  formatSnapshotBytes,
  localSnapshotNextSteps,
  maintenanceWorkerSource,
  remoteRestoreBaselineRepairNotice,
  remoteRestoreTargetReadinessError,
  remoteSnapshotNextSteps,
  reverifyRemoteRestoreTargetIfFingerprintChanged,
  restoreLocalMedia,
  restoredRemoteMediaMismatch,
  snapshotCreatedMessage,
  snapshotMaintenanceRouting,
  snapshotMediaProgressMessage,
  type SnapshotRestoreJournal,
  snapshotWorkerErrorDetail,
  validateRemoteRestoreBaselineRepair,
  validateRestoreJournal,
  verifyRestoredRemoteMediaWithRetries,
  uploadRemoteObject,
  canRepairRemoteRestoreBaseline,
} from "../../../manage-cli/snapshot";
import type {MicrofeedConfig} from "../../../manage-cli/types";
import {Miniflare} from "miniflare";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, {force: true, recursive: true})
  ));
});

describe("snapshot migration history", () => {
  it("accepts only an ordered database-ledger prefix", async () => {
    const migrations = await repositoryMigrations();

    expect(validateAppliedMigrationPrefix(
      migrations.slice(0, 2).map(({filename}) => filename),
      migrations,
    )).toEqual(migrations.slice(0, 2));
    expect(() => validateAppliedMigrationPrefix(
      [migrations[1]!.filename],
      migrations,
    )).toThrow("diverges at position 1");
    expect(() => validateAppliedMigrationPrefix(
      [...migrations.map(({filename}) => filename), "9999_future.sql"],
      migrations,
    )).toThrow("newer than this checkout");
  });

  it("rejects newer, missing, reordered, and edited historical migrations", async () => {
    const migrations = await repositoryMigrations();
    expect(validateSnapshotMigrations(migrations.slice(0, 2), migrations))
      .toEqual({pending: migrations.slice(2)});
    expect(() => validateSnapshotMigrations(
      [...migrations, {filename: "9999_future.sql", sha256: "a".repeat(64)}],
      migrations,
    )).toThrow("newer");
    expect(() => validateSnapshotMigrations(
      [migrations[1]!],
      migrations,
    )).toThrow("diverges");
    expect(() => validateSnapshotMigrations(
      [{...migrations[0]!, sha256: "0".repeat(64)}],
      migrations,
    )).toThrow("was edited");
  });

  it("requires every application table to be classified", () => {
    expect(() => assertClassifiedTables([
      "channels",
      "items",
      "settings",
      "future_queue",
    ])).toThrow("future_queue");
    expect(applicationTablesFromSqlite([
      "_cf_KV",
      "channels",
      "d1_kv",
      "d1_migrations",
      "ext_admin_typeahead",
      "ext_admin_typeahead_data",
      "ext_admin_typeahead_idx",
      "sqlite_sequence",
    ])).toEqual(["channels"]);
    expect(SNAPSHOT_TABLES.internal).toContain("d1_kv");
    expect(SNAPSHOT_TABLES.ephemeral).toContain("item_create_idempotency");
    expect(SNAPSHOT_TABLES.ephemeral).toContain("webhook_endpoints");
    expect(SNAPSHOT_TABLES.ephemeral).toContain("webhook_deliveries");
    expect(SNAPSHOT_TABLES.ephemeral).toContain("webhook_settings");
    expect(SNAPSHOT_TABLES.durable).toContain("pages");
    expect(SNAPSHOT_TABLES.durable).toContain("site_files");
  });

  it("classifies every table the repository migrations create (C7')", async () => {
    // The production pipeline refuses a snapshot when a table it finds in the
    // live database is missing from SNAPSHOT_TABLES. This test closes the loop
    // on the other side: every CREATE TABLE in the checked-in migrations must
    // already be classified, so a future ext_ table cannot ship unclassified
    // and only blow up at snapshot time on a live deployment.
    //
    // 已退役的表（建过、又被后续迁移 DROP 掉）不参与分类：快照里不会有它们，
    // 要求给它们登记分类只会让每次退役都要在 SNAPSHOT_TABLES 里留一行死条目。
    const {alive} = await migrationTableLifecycle();
    // FTS5 virtual tables and their shadow tables are filtered by prefix in
    // production (applicationTablesFromSqlite); mirror that here.
    const application = alive.filter((table) =>
      table &&
      !ITEM_SEARCH_VIRTUAL_TABLE_PREFIXES.some((prefix) =>
        table === prefix || table.startsWith(`${prefix}_`)
      ),
    );
    expect(application.length).toBeGreaterThan(0);
    expect(() => assertClassifiedTables(application)).not.toThrow();
  });

  it("extracts explicit index definitions without matching comments or data", () => {
    expect(migrationIndexDefinitions(`
      -- CREATE INDEX ignored_comment ON channels(status);
      CREATE TABLE channels (id TEXT, status INTEGER, note TEXT);
      INSERT INTO channels VALUES ('id', 1, 'CREATE INDEX ignored_data;');
      CREATE UNIQUE INDEX IF NOT EXISTS "channel status"
        ON channels(status);
      /* CREATE INDEX ignored_block ON channels(note); */
      CREATE INDEX [channel_note] ON channels(note);
    `)).toEqual([
      {
        name: "channel status",
        sql: "CREATE UNIQUE INDEX IF NOT EXISTS \"channel status\"\n" +
          "        ON channels(status);",
      },
      {
        name: "channel_note",
        sql: "CREATE INDEX [channel_note] ON channels(note);",
      },
    ]);
  });
});

describe("snapshot command progress", () => {
  it("formats live media progress and the successful archive path", () => {
    expect(formatSnapshotBytes(0)).toBe("0 B");
    expect(formatSnapshotBytes(1536)).toBe("1.5 KiB");
    expect(snapshotMediaProgressMessage({
      downloadedBytes: 1536,
      objectCount: 4,
      objectNumber: 2,
      totalBytes: 4 * 1024,
    })).toBe("Downloading R2 media: object 2 of 4; 1.5 KiB of 4.0 KiB");
    expect(snapshotMediaProgressMessage({
      downloadedBytes: 0,
      objectCount: 0,
      objectNumber: 0,
      totalBytes: 0,
    })).toBe("R2 media bucket is empty; no objects to download");
    expect(snapshotCreatedMessage("/tmp/microfeed-org.tar.gz")).toBe(
      "✅ Snapshot created at /tmp/microfeed-org.tar.gz. It contains " +
        "sensitive data, is unencrypted, and is readable only by your user account.",
    );
  });

  it("prints the exact local login setup command only when it is needed", () => {
    expect(localSnapshotNextSteps("microfeed-org-local", true)).toBe(
      "Set up the local dashboard login:\n\n" +
        "yarn manage auth setup \\\n" +
        "  --instance microfeed-org-local\n\n" +
        "Then run `yarn dev --instance microfeed-org-local` to start it.",
    );
    expect(localSnapshotNextSteps("microfeed-org-local", false)).toBe(
      "Run `yarn dev --instance microfeed-org-local` to start it.",
    );
  });
});

function createMigrationLedger(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

async function applyMigrationRange(
  database: DatabaseSync,
  migrations: Awaited<ReturnType<typeof repositoryMigrations>>,
  start: number,
  end: number,
): Promise<void> {
  for (const migration of migrations.slice(start, end)) {
    database.exec(await readFile(
      path.join(repositoryRoot, "migrations", migration.filename),
      "utf8",
    ));
    database.prepare("INSERT INTO d1_migrations (name) VALUES (?)")
      .run(migration.filename);
  }
}

function insertRepresentativeData(database: DatabaseSync, position: number): void {
  database.exec(`
    INSERT INTO channels (id, status, is_primary, data)
      VALUES ('channel0001', 1, 1, '{"title":"Saved channel"}');
    INSERT INTO items (id, status, data)
      VALUES ('item0000001', 1, '{"title":"Saved item"}');
    INSERT INTO settings (category, data)
      VALUES ('webGlobalSettings', '{"publicBucketUrl":"https://old.example/media/"}');
  `);
  if (position < 6) {
    database.exec(`
      INSERT INTO settings (category, data)
      VALUES (
        'apiSettings',
        '{"enabled":true,"apps":[{"id":"snapshot-api-key","name":"Snapshot integration","token":"snapshot-secret","createdAtMs":1725000000000}]}'
      );
    `);
  } else {
    // 0148（mf_ key 哈希化）前后 schema 不同：按实际列分支插入——注意判据用
    // api_key_hint（0148 独有）；secret_hash 自 0033 就存在，不能作判据。
    const hasHashColumn = (database.prepare(
      "SELECT COUNT(*) AS c FROM pragma_table_info('api_keys') WHERE name = 'api_key_hint'",
    ).get() as {c: number}).c > 0;
    if (hasHashColumn) {
      database.exec(`
        INSERT INTO api_keys
          (id, name, secret_hash, api_key_hint, created_at_ms, updated_at_ms)
        VALUES
          ('snapshot-api-key', 'Snapshot integration',
           '${createHash("sha256").update("snapshot-secret").digest("hex")}',
           'cret', 1725000000000, 1725000000000);
      `);
    } else {
      database.exec(`
        INSERT INTO api_keys
          (id, name, api_key, created_at_ms, updated_at_ms)
        VALUES
          ('snapshot-api-key', 'Snapshot integration', 'snapshot-secret',
           1725000000000, 1725000000000);
      `);
    }
  }
  if (position >= 2) {
    database.exec(`
      INSERT INTO auth_user
        (id, name, email, emailVerified, createdAt, updatedAt, role)
      VALUES
        ('owner', 'Owner', 'owner@example.com', 1,
         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'admin');
      INSERT INTO auth_account
        (id, accountId, providerId, userId, password, createdAt, updatedAt)
      VALUES
        ('credential', 'owner', 'credential', 'owner', 'password-hash',
         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
  }
}

function quoteSql(value: unknown): string {
  if (value === null) return "NULL";
  if (typeof value === "number") return String(value);
  return `'${String(value).replaceAll("'", "''")}'`;
}

function snapshotSql(
  database: DatabaseSync,
  includeIndexes = true,
): {data: string; schema: string} {
  const allTables = database.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND " +
      "name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all() as Array<{name: string}>;
  const exportedTables = new Set([
    ...applicationTablesFromSqlite(allTables.map(({name}) => name)),
    "d1_migrations",
  ]);
  const schemaRows = (database.prepare(
    "SELECT name, sql, tbl_name, type FROM sqlite_schema " +
      "WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' " +
      `${includeIndexes ? "" : "AND type <> 'index' "}` +
      "ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 " +
      "WHEN 'trigger' THEN 2 ELSE 3 END, name",
  ).all() as Array<{
    name: string;
    sql: string;
    tbl_name: string;
    type: string;
  }>).filter(({name, tbl_name, type}) =>
    exportedTables.has(type === "table" ? name : tbl_name) &&
    !name.startsWith("item_search_") &&
    !name.startsWith("items_search_") &&
    !name.startsWith("items_site_search_") &&
    !name.startsWith("pages_site_search_") &&
    !name.startsWith("site_search_documents_after_") &&
    !name.startsWith(ADMIN_TYPEAHEAD_TRIGGER_PREFIX) &&
    !ITEM_SEARCH_VIRTUAL_TABLE_PREFIXES.some((prefix) =>
      name === prefix || name.startsWith(`${prefix}_`)
    )
  );
  // 数据只导出「schema 里真的建出来」的表：schemaRows 会剔掉派生 FTS / 触发器影子表，
  // 若数据侧仍按 exportedTables 全量导出，恢复时就会 INSERT 到一张没有 CREATE 的表上。
  const schemaTables = schemaRows
    .filter(({type}) => type === "table")
    .map(({name}) => name);
  const data: string[] = [];
  for (const name of schemaTables) {
    if (new Set<string>([
      ...SNAPSHOT_TABLES.ephemeral,
      ...SNAPSHOT_TABLES.targetSpecific,
    ]).has(name)) {
      continue;
    }
    // 生成列（`auth_user.email_usable`，0157）不能出现在 INSERT 的列清单里，SQLite
    // 会直接拒绝。`wrangler d1 export` 走的 sqlite3 dump 本来就不导生成列，这里按
    // 同一口径取列：`table_xinfo` 的 hidden 为 0 才是可写列（2/3 分别是虚拟/存储生成列）。
    const columns = (database
      .prepare(`PRAGMA table_xinfo("${name}")`)
      .all() as Array<{hidden: number; name: string}>)
      .filter((column) => column.hidden === 0)
      .map((column) => column.name);
    const rows = database
      .prepare(
        `SELECT ${columns.map((column) => `"${column}"`).join(", ")} FROM "${name}"`,
      )
      .all() as Array<Record<string, unknown>>;
    for (const row of rows) {
      const columnList = Object.keys(row).map((column) => `"${column}"`).join(", ");
      data.push(
        `INSERT INTO "${name}" (${columnList}) VALUES (` +
          `${Object.values(row).map(quoteSql).join(", ")});`,
      );
    }
  }
  return {
    data: data.join("\n"),
    schema: schemaRows.map(({sql}) => `${sql};`).join("\n"),
  };
}

/** `CREATE INDEX ... ON <table>` 里的表名；取不到时返回空串。 */
function indexOwnerTable(sql: string): string {
  return /\bON\s+[^A-Za-z0-9_]*([A-Za-z0-9_]+)/iu.exec(sql)?.[1] ?? "";
}

/** 派生 FTS 表及其影子表：快照导出不收录，索引也就不该重建。 */
function isDerivedTable(name: string): boolean {
  return ITEM_SEARCH_VIRTUAL_TABLE_PREFIXES.some((prefix) =>
    name === prefix || name.startsWith(`${prefix}_`)
  );
}

/**
 * 迁移目录里每张表的终态：按文件名顺序逐条语句回放「建表 / 删表」，
 * 回放结束仍在 `alive` 里的才是活表。
 *
 * 必须按语句顺序而不是按集合判断：`api_keys`、`ext_api_access_log`、
 * `ext_user_permissions` 这几张都经历过「删表重建」（0148、0131 等），
 * 只把所有 DROP 收进一个集合会把它们当成已退役，索引期望集跟着被剔空。
 */
async function migrationTableLifecycle(): Promise<{
  alive: string[];
  retired: Set<string>;
}> {
  const migrationsDirectory = path.join(repositoryRoot, "migrations");
  const filenames = (await readdir(migrationsDirectory))
    .filter((filename) => filename.endsWith(".sql"))
    .sort();
  expect(filenames.length).toBeGreaterThan(0);
  const alive = new Set<string>();
  const seen = new Set<string>();
  for (const filename of filenames) {
    const sql = await readFile(path.join(migrationsDirectory, filename), "utf8");
    // 剥掉行注释，注释里写过的 CREATE / DROP 不算数。
    const code = sql.replace(/^\s*--.*$/gmu, "");
    for (const match of code.matchAll(
      /(CREATE\s+(?:VIRTUAL\s+)?TABLE|DROP\s+TABLE|ALTER\s+TABLE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?[^A-Za-z0-9_]*([A-Za-z0-9_]+)([^;]*)/giu,
    )) {
      const action = (match[1] ?? "").toUpperCase();
      const table = match[2] ?? "";
      if (!table) continue;
      if (action.startsWith("CREATE")) {
        alive.add(table);
        seen.add(table);
        continue;
      }
      if (action.startsWith("DROP")) {
        alive.delete(table);
        continue;
      }
      // 「建新表 → 拷数据 → 删旧表 → RENAME」是仓库里的重建写法（0038、0148）。
      // 旧名删掉后必须把新名放回活表集，否则重建过的表会被误判成已退役。
      // 不带 RENAME 的 ALTER（ADD COLUMN 之类）不动表的存在性。
      const renamed = /RENAME\s+TO\s+[^A-Za-z0-9_]*([A-Za-z0-9_]+)/iu.exec(
        match[3] ?? "",
      )?.[1];
      if (renamed) {
        alive.delete(table);
        alive.add(renamed);
        seen.add(renamed);
      }
    }
  }
  const retired = new Set([...seen].filter((table) => !alive.has(table)));
  return {alive: [...alive], retired};
}

describe("migration upgrades from historical snapshot positions", () => {
  it("upgrades both a normal database and a schema/data snapshot from every released head", async () => {
    const migrations = await repositoryMigrations();
    // 每个迁移里的索引 DDL 操作，按语句顺序保留 create/drop，预读一次供两处重放使用。
    const migrationIndexOps = await Promise.all(migrations.map(async (migration) =>
      migrationIndexOperations(await readFile(
        path.join(repositoryRoot, "migrations", migration.filename),
        "utf8",
      ))
    ));
    // 「建新表 → 拷数据 → 删旧表 → 重命名」是仓库里的重建写法（0173、0176）。
    // DROP TABLE 会带走该表全部索引，迁移里没有对应的 DROP INDEX，故单独记一份。
    const migrationDropTables = await Promise.all(migrations.map(async (migration) => {
      const sql = await readFile(
        path.join(repositoryRoot, "migrations", migration.filename),
        "utf8",
      );
      const code = sql.replace(/^\s*--.*$/gmu, "");
      return [...code.matchAll(
        /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?[^A-Za-z0-9_]*([A-Za-z0-9_]+)/giu,
      )].map((match) => match[1] ?? "");
    }));
    // 最终索引集：按迁移顺序重放每一条 create/drop，扣除像 0091 那样被后续 DROP 掉的
    // 冗余索引，同时保留 0102/0022 那种「先删后建」重建出来的索引——只看语句顺序才分得清。
    // 表被 DROP 时它的索引随表一起消失（SQLite 语义），迁移里没有对应的 DROP INDEX，
    // 所以还要按「索引所属表已退役」再剔一遍，否则 0151 这类整表退役会漏算。
    const {retired} = await migrationTableLifecycle();
    const expectedIndexes: string[] = (() => {
      const names = new Map<string, string>();
      migrationIndexOps.forEach((operations, index) => {
        for (const table of migrationDropTables[index] ?? []) {
          for (const [name, owner] of names) {
            if (owner === table) names.delete(name);
          }
        }
        for (const operation of operations) {
          if (operation.kind === "create") {
            names.set(operation.name, indexOwnerTable(operation.sql));
          } else {
            names.delete(operation.name);
          }
        }
      });
      return [...names]
        .filter(([, owner]) => !retired.has(owner) && !isDerivedTable(owner))
        .map(([name]) => name)
        .sort();
    })();
    for (let position = 1; position <= migrations.length; position += 1) {
      const normal = new DatabaseSync(":memory:");
      createMigrationLedger(normal);
      await applyMigrationRange(normal, migrations, 0, position);
      insertRepresentativeData(normal, position);
      await applyMigrationRange(normal, migrations, position, migrations.length);

      const source = new DatabaseSync(":memory:");
      createMigrationLedger(source);
      await applyMigrationRange(source, migrations, 0, position);
      insertRepresentativeData(source, position);
      const exported = snapshotSql(source, false);
      const restored = new DatabaseSync(":memory:");
      restored.exec(exported.schema);
      restored.exec(
        `PRAGMA defer_foreign_keys=ON; BEGIN TRANSACTION;\n${exported.data}\nCOMMIT;`,
      );
      const repairedIndexes = new Map<string, string>();
      migrationIndexOps.slice(0, position).forEach((operations, index) => {
        // 与终态索引集同理：DROP TABLE 带走该表全部索引，避免把
        // 0173/0176 重建 book_info 之前建的索引重新建回去。
        for (const table of migrationDropTables[index] ?? []) {
          for (const [name, sql] of repairedIndexes) {
            if (indexOwnerTable(sql) === table) repairedIndexes.delete(name);
          }
        }
        for (const operation of operations) {
          if (operation.kind === "create") {
            const owner = indexOwnerTable(operation.sql);
            // 快照里没有的表（已退役 / 派生 FTS）不能重建索引，否则恢复时
            // 会对着不存在的表执行 CREATE INDEX。
            if (retired.has(owner) || isDerivedTable(owner)) continue;
            repairedIndexes.set(operation.name, operation.sql);
          } else {
            // 撤销在 position 之前已被后续迁移删除的索引，避免把 0091 删掉的冗余索引
            // 重新建回去（这一段之后的迁移不会再删它，重建后就再也删不掉）。
            repairedIndexes.delete(operation.name);
          }
        }
      });
      restored.exec([...repairedIndexes.values()].join("\n"));
      // 快照 schema 会剔除派生的 FTS 虚拟表。当 released head 位于 0013（建 site_search
      // 表）之后、0090（重建触发器）之前时，重放的 0090 会 CREATE TRIGGER 引用不存在的
      // site_search 表而报错；0151 随后把这些表整体退役（ADR-0051），所以这里只补
      // 「让 0090 能重放」的最小表结构，0151 重放时 DROP 干净，最终态与全量路径一致。
      // 仅在 pages 已存在（0013 已在 position 之前应用）时补建，否则表由重放的
      // 0013 正常创建，低水位无需补建（此时 pages 尚不存在，补建会引用缺表）。
      if (restored.prepare(
        "SELECT 1 AS present FROM sqlite_schema WHERE type = 'table' AND name = 'pages'",
      ).get()) {
        restored.exec(`
          CREATE TABLE IF NOT EXISTS site_search_documents (
            id INTEGER PRIMARY KEY, content_type TEXT, content_id TEXT,
            status INTEGER, title TEXT, content_text TEXT,
            published_at TEXT, updated_at TEXT, image TEXT,
            UNIQUE(content_type, content_id)
          );
          CREATE VIRTUAL TABLE IF NOT EXISTS site_search_exact USING fts5(
            content_type UNINDEXED, content_id UNINDEXED, title, content_text,
            tokenize = 'unicode61 remove_diacritics 2'
          );
          CREATE VIRTUAL TABLE IF NOT EXISTS site_search_title_trigram USING fts5(
            content_type UNINDEXED, content_id UNINDEXED, title, tokenize = 'trigram'
          );
        `);
      }
      await applyMigrationRange(restored, migrations, position, migrations.length);

      for (const database of [normal, restored]) {
        const ledger = database.prepare(
          "SELECT name FROM d1_migrations ORDER BY id",
        ).all() as Array<{name: string}>;
        expect(ledger.map(({name}) => name)).toEqual(
          migrations.map(({filename}) => filename),
        );
        expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(database.prepare(
          "SELECT json_extract(data, '$.title') AS title FROM channels " +
            "WHERE id = 'channel0001'",
        ).get()).toEqual({title: "Saved channel"});
        // 0148（mf_ key 哈希化）后的不变量：明文列不存在；行在重造中幸存。
        // 0148 之前的插入经滚动后 secret_hash/api_key_hint 为 NULL（SQLite
        // 无法在库内做 sha256），0148 后的直接插入带真哈希——两组合法形态。
        const keyRow = database.prepare(
          "SELECT id, name, secret_hash, api_key_hint FROM api_keys " +
            "WHERE id = 'snapshot-api-key'",
        ).get() as {
          api_key_hint: string | null;
          id: string;
          name: string;
          secret_hash: string | null;
        } | undefined;
        expect(keyRow).toMatchObject({
          id: "snapshot-api-key",
          name: "Snapshot integration",
        });
        expect(keyRow?.secret_hash === null)
          .toBe(keyRow?.api_key_hint === null);
        const indexes = database.prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'index' AND " +
            "sql IS NOT NULL ORDER BY name",
        ).all() as Array<{name: string}>;
        expect(indexes.map(({name}) => name)).toEqual(expectedIndexes);
        const tables = database.prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
        ).all() as Array<{name: string}>;
        // 历史位置上仍然存在的「后来被 DROP 的表」不参与分类：终态里没有它们，
        // 真机快照也不会碰到（0151 退役 site_search_* 就是这一类）。
        expect(() => assertClassifiedTables(
          applicationTablesFromSqlite(tables.map(({name}) => name))
            .filter((name) => !retired.has(name)),
        )).not.toThrow();
        if (position >= 2) {
          expect(database.prepare(
            "SELECT email FROM auth_user WHERE id = 'owner'",
          ).get()).toEqual({email: "owner@example.com"});
          expect(database.prepare(
            "SELECT password FROM auth_account WHERE id = 'credential'",
          ).get()).toEqual({password: "password-hash"});
        }
      }
      normal.close();
      source.close();
      restored.close();
    }
    // The loop runs once per migration and each pass replays the whole history,
    // so its runtime scales with the schema history; raise the cap as the
    // migration list grows rather than let a busy full-suite run time it out.
    // 206 migrations measured 116s on a dev box, i.e. right at the old 120s cap.
  }, 300_000);

  it("covers column, data, index, and authentication transformations in fixture history", async () => {
    const fixtureDirectory = path.join(
      repositoryRoot,
      "tests",
      "fixtures",
      "snapshot-migrations",
    );
    const fixtures = (await import("node:fs/promises")).readdir(fixtureDirectory);
    const filenames = (await fixtures).sort();
    const database = new DatabaseSync(":memory:");
    for (const filename of filenames) {
      database.exec(await readFile(path.join(fixtureDirectory, filename), "utf8"));
    }
    expect(database.prepare(
      "SELECT slug FROM fixture_channels WHERE id = 'fixture'",
    ).get()).toEqual({slug: "migrated-title"});
    expect(database.prepare(
      "SELECT role FROM fixture_auth_user WHERE id = 'owner'",
    ).get()).toEqual({role: "administrator"});
    expect(database.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'index' AND " +
        "name = 'fixture_channels_slug_idx'",
    ).get()).toEqual({name: "fixture_channels_slug_idx"});
    database.close();
  });

  it("surfaces a failed forward migration without advancing its ledger", async () => {
    const database = new DatabaseSync(":memory:");
    createMigrationLedger(database);
    database.exec("CREATE TABLE stable_data (id TEXT PRIMARY KEY);");
    database.prepare("INSERT INTO stable_data (id) VALUES (?)").run("preserved");
    const failedMigration = await readFile(path.join(
      repositoryRoot,
      "tests",
      "fixtures",
      "snapshot-migrations-failed",
      "0006_failure.sql",
    ), "utf8");

    expect(() => database.exec(failedMigration)).toThrow();
    expect(database.prepare("SELECT id FROM stable_data").get()).toEqual({
      id: "preserved",
    });
    expect(database.prepare("SELECT name FROM d1_migrations").all()).toEqual([]);
    database.close();
  });
});

describe("remote restore resume journal", () => {
  const config: MicrofeedConfig = {
    accountId: "account-id",
    adminPath: "admin",
    completedSteps: [],
    customDomain: null,
    d1: {id: "database-id", name: "target-db", reuse: false},
    deploymentUrl: "https://target.example.workers.dev",
    hosting: "cloudflare",
    instanceId: "instance-id",
    instanceName: "target",
    projectName: "target",
    r2: {name: "target-media", reuse: false, setupMode: "automatic"},
  };
  const journal: SnapshotRestoreJournal = {
    accountId: "account-id",
    archiveSha256: "a".repeat(64),
    databaseId: "database-id",
    instanceId: "instance-id",
    r2BucketName: "target-media",
    stage: "migrations-applied",
    startedAt: "2026-08-01T00:00:00.000Z",
  };

  it("resumes only the identical archive against the identical target", () => {
    expect(() => validateRestoreJournal(
      journal,
      config,
      "a".repeat(64),
    )).not.toThrow();
    expect(() => validateRestoreJournal(
      journal,
      config,
      "b".repeat(64),
    )).toThrow("different snapshot restore");
    expect(() => validateRestoreJournal(
      journal,
      {...config, d1: {...config.d1, id: "replacement-db"}},
      "a".repeat(64),
    )).toThrow("different snapshot restore");
  });

  it("generates a syntactically valid maintenance Worker with streamed multipart cleanup", () => {
    const source = maintenanceWorkerSource();
    expect(() => new Function(
      source.replace("export default", "return"),
    )).not.toThrow();
    expect(source).toContain("uploadPart(partNumber, request.body)");
    expect(source).toContain(".abort()");
    expect(source).toContain("status: 503");
  });

  it("temporarily enables a private workers.dev control endpoint", () => {
    expect(snapshotMaintenanceRouting(config)).toEqual({
      preview_urls: false,
      routes: [],
      workers_dev: true,
    });
    expect(snapshotMaintenanceRouting({
      ...config,
      customDomain: "copy.example.com",
    })).toEqual({
      preview_urls: false,
      routes: [{
        custom_domain: true,
        pattern: "copy.example.com",
      }],
      workers_dev: true,
    });
  });

  it("summarizes an HTML endpoint error instead of printing the whole page", () => {
    expect(snapshotWorkerErrorDetail(
      "<!doctype html><title>Page not found</title><body>large page</body>",
      "text/html; charset=UTF-8",
    )).toBe(
      "Cloudflare returned an HTML page titled `Page not found` instead of " +
        "the maintenance API.",
    );
    expect(snapshotWorkerErrorDetail("", "text/plain")).toBe(
      "No error detail was returned.",
    );
  });

  it("aborts an incomplete remote multipart upload after a streamed part failure", async () => {
    const directory = await temporaryDirectory("microfeed-multipart-");
    await mkdir(path.join(directory, "media"));
    const filename = path.join(directory, "media", "00000001");
    await writeFile(filename, "");
    await truncate(filename, 9 * 1024 * 1024);
    const actions: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (
      input: URL | RequestInfo,
      init?: RequestInit,
    ) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      const action = url.searchParams.get("action") ?? "";
      actions.push(action);
      if (action === "create") {
        return Response.json({uploadId: "upload-id"});
      }
      if (action === "part") {
        const stream = init?.body as unknown as AsyncIterable<Uint8Array>;
        for await (const _chunk of stream) {
          // Consume the file stream so its descriptor is closed in the test.
        }
        return Response.json({error: "injected failure"}, {status: 500});
      }
      if (action === "abort") {
        return Response.json({aborted: true});
      }
      throw new Error(`Unexpected action: ${action}`);
    }));

    await expect(uploadRemoteObject(
      "https://restore.example.test/__microfeed_snapshot_restore/v1",
      "token",
      directory,
      {
        archivePath: "media/00000001",
        customMetadata: {},
        etag: null,
        httpMetadata: {contentType: "application/octet-stream"},
        key: "production/large.bin",
        sha256: "0".repeat(64),
        size: 9 * 1024 * 1024,
        storageClass: "Standard",
        uploaded: null,
      },
    )).rejects.toThrow("injected failure");
    expect(actions).toEqual(["create", "part", "abort"]);
  });

  it("reports exact restored R2 inventory differences", () => {
    const object = {
      archivePath: "media/00000001",
      customMetadata: {},
      etag: null,
      httpMetadata: {
        cacheControl: "no-cache",
        contentType: "image/png",
      },
      key: "production/cover.png",
      sha256: "0".repeat(64),
      size: 12,
      storageClass: "Standard",
      uploaded: null,
    };
    expect(restoredRemoteMediaMismatch([object], [{
      customMetadata: {},
      httpMetadata: {contentType: "image/png"},
      key: object.key,
      size: 11,
      storageClass: "Standard",
    }, {
      key: "unexpected.txt",
      size: 1,
    }])).toBe(
      "Restored R2 verification found 3 differences (snapshot: 1 objects; " +
        "restored: 2 objects):\n" +
        "- \"production/cover.png\" has 11 bytes; expected 12\n" +
        "- \"production/cover.png\" metadata is " +
        '{"customMetadata":{},"httpMetadata":{"contentType":"image/png"},' +
        '"storageClass":"Standard"}; expected ' +
        '{"customMetadata":{},"httpMetadata":{"cacheControl":"no-cache",' +
        '"contentType":"image/png"},"storageClass":"Standard"}\n' +
        '- unexpected object "unexpected.txt"',
    );
    expect(restoredRemoteMediaMismatch([object], [{
      customMetadata: {},
      httpMetadata: object.httpMetadata,
      key: object.key,
      size: object.size,
      storageClass: object.storageClass,
    }])).toBeNull();
  });

  it("retries a transient restored R2 inventory mismatch", async () => {
    const object = {
      archivePath: "media/00000001",
      customMetadata: {},
      etag: null,
      httpMetadata: {contentType: "image/png"},
      key: "production/cover.png",
      sha256: "0".repeat(64),
      size: 12,
      storageClass: "Standard",
      uploaded: null,
    };
    const list = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([object]);
    const pause = vi.fn(async () => undefined);
    const onRetry = vi.fn();

    await verifyRestoredRemoteMediaWithRetries({
      expected: [object],
      list,
      onRetry,
      pause,
      retryDelays: [25],
    });

    expect(list).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledWith(25);
    expect(onRetry).toHaveBeenCalledWith(
      25,
      expect.stringContaining('missing object "production/cover.png"'),
    );
  });

  it("reports a restored R2 mismatch after every retry", async () => {
    await expect(verifyRestoredRemoteMediaWithRetries({
      expected: [],
      list: async () => [{key: "unexpected.txt", size: 1}],
      pause: async () => undefined,
      retryDelays: [0, 0],
    })).rejects.toThrow('unexpected object "unexpected.txt"');
  });
});

describe("remote restore target readiness", () => {
  const config: MicrofeedConfig = {
    accountId: "account-id",
    adminPath: "admin",
    completedSteps: ["d1-ready", "r2-ready"],
    customDomain: null,
    d1: {id: "database-id", name: "restored-podcast-db", reuse: false},
    deploymentUrl: null,
    hosting: "cloudflare",
    instanceId: "instance-id",
    instanceName: "restored-podcast",
    projectName: "restored-podcast",
    r2: {
      name: "restored-podcast-media",
      reuse: false,
      setupMode: "automatic",
    },
  };

  it("explains that a valid archive still needs a completed target", () => {
    expect(remoteRestoreTargetReadinessError(config)).toBe(
      "Snapshot archive validation passed, but instance `restored-podcast` " +
        "is not ready for remote restore. Initialization did not finish " +
        "successfully, so the CLI never recorded the fresh-target safety " +
        "fingerprint for its D1 database and R2 bucket. Initialization must " +
        "complete successfully before you retry remote restore. Remote " +
        "restore did not start; no target data was changed.",
    );
  });

  it("identifies reused resources and accepts a recorded fresh target", () => {
    const resumedConfig: MicrofeedConfig = {
      ...config,
      completedSteps: [
        "d1-ready",
        "r2-ready",
        "worker-deployed",
        "deployment-verified",
      ],
      d1: {...config.d1, reuse: true},
      r2: {...config.r2, reuse: true},
    };
    const resumedError = remoteRestoreTargetReadinessError(resumedConfig);
    expect(resumedError).toContain(
      "The CLI has no fresh-target safety fingerprint, so it cannot prove",
    );
    expect(resumedError).toContain(
      "D1 database `restored-podcast-db` is marked as reused. " +
        "R2 bucket `restored-podcast-media` is marked as reused.",
    );
    expect(resumedError).toContain(
      "Run the restore with `--dry-run`. The CLI will automatically repair",
    );
    expect(canRepairRemoteRestoreBaseline(resumedConfig)).toBe(true);
    expect(canRepairRemoteRestoreBaseline(config)).toBe(false);
    expect(remoteRestoreTargetReadinessError({
      ...resumedConfig,
      restoreBaseline: {
        createdAt: "2026-08-02T00:00:00.000Z",
        fingerprint: "fingerprint",
      },
    })).toBeNull();
  });

  it("explains automatic local fingerprint repair without asking a question", () => {
    const notice = remoteRestoreBaselineRepairNotice(config);
    expect(notice.title).toBe("Fresh snapshot restore target verified");
    expect(notice.message).toContain(
      "Snapshot restore: not started\nCloudflare changes: none",
    );
    expect(notice.message).toContain(
      "Local safety record: saving automatically so the later restore will " +
        "refuse to start if this target changes",
    );
  });

  it("fully reverifies a target when its saved fingerprint changed", async () => {
    const reverify = vi.fn(async () => undefined);
    await expect(reverifyRemoteRestoreTargetIfFingerprintChanged({
      currentFingerprint: "after-first-page-bootstrap",
      expectedFingerprint: "after-initialization",
      reverify,
    })).resolves.toBe(true);
    expect(reverify).toHaveBeenCalledOnce();
  });

  it("uses a matching fingerprint without running the expensive recheck", async () => {
    const reverify = vi.fn(async () => undefined);
    await expect(reverifyRemoteRestoreTargetIfFingerprintChanged({
      currentFingerprint: "unchanged",
      expectedFingerprint: "unchanged",
      reverify,
    })).resolves.toBe(false);
    expect(reverify).not.toHaveBeenCalled();
  });

  it("rejects fingerprint drift when the full freshness proof fails", async () => {
    await expect(reverifyRemoteRestoreTargetIfFingerprintChanged({
      currentFingerprint: "changed",
      expectedFingerprint: "saved",
      reverify: async () => {
        throw new Error("D1 contains user-created content");
      },
    })).rejects.toThrow("D1 contains user-created content");
  });
});

describe("remote snapshot next steps", () => {
  it("prints the exact login setup command when the snapshot has no owner", () => {
    expect(remoteSnapshotNextSteps("microfeed-copy1", true)).toBe(
      "Remote restore complete for microfeed-copy1.\n\n" +
        "The snapshot did not contain an administrator login. Set it up now:\n\n" +
        "yarn manage auth setup \\\n" +
        "  --instance microfeed-copy1",
    );
  });

  it("does not request setup when the restored owner was preserved", () => {
    expect(remoteSnapshotNextSteps("microfeed-copy1", false)).toBe(
      "Remote restore complete for microfeed-copy1.",
    );
  });
});

describe("remote restore baseline repair", () => {
  const applicationTables = [
    ...SNAPSHOT_TABLES.durable,
    ...SNAPSHOT_TABLES.ephemeral,
    ...SNAPSHOT_TABLES.targetSpecific,
  ];
  const valid = {
    allowInitialPasswordSetup: true,
    applicationRowCounts: Object.fromEntries(
      [...SNAPSHOT_TABLES.durable, ...SNAPSHOT_TABLES.ephemeral]
        .map((table) => [table, 0]),
    ),
    applicationTables,
    appliedMigrations: ["0001.sql", "0002.sql"],
    bootstrapChannelRows: [],
    bootstrapSettingRows: [],
    bootstrapWorkerName: "restored-podcast",
    currentIndexes: ["channels_status"],
    currentMigrations: ["0001.sql", "0002.sql"],
    expectedInstanceId: "target-instance-id",
    expectedIndexes: ["channels_status"],
    expectedPublicOrigins: ["https://copy.example.com"],
    initialPasswordSetupRows: [],
    installationInstanceIds: ["target-instance-id"],
    r2ObjectCount: 0,
  };

  it("accepts a current target with no application rows", () => {
    expect(() => validateRemoteRestoreBaselineRepair(valid)).not.toThrow();
  });

  const bootstrapChannelRows = [{
    data: JSON.stringify({
      categories: [],
      copyright: "©{{current_year}}",
      image: "/assets/default/channel-image.png",
      "itunes:block": false,
      "itunes:complete": false,
      "itunes:explicit": false,
      "itunes:type": "episodic",
      language: "en-us",
      link: "https://copy.example.com",
    }),
    id: "Abc_123-Xyz",
    is_primary: 1,
    status: 1,
  }];
  const bootstrapSettingRows = [
    {category: "access", data: JSON.stringify({currentPolicy: "public"})},
    {category: "analytics", data: JSON.stringify({})},
    {category: "customCode", data: JSON.stringify({})},
    {
      category: "subscribeMethods",
      data: JSON.stringify({methods: [
        {
          editable: false,
          enabled: true,
          id: "Rss_123-Abc",
          image: "/assets/brands/subscribe/rss.png",
          name: "RSS",
          type: "rss",
          url: "",
        },
        {
          editable: false,
          enabled: true,
          id: "Json123-Abc",
          image: "/assets/brands/subscribe/json.png",
          name: "JSON",
          type: "json",
          url: "",
        },
      ]}),
    },
    {
      category: "webGlobalSettings",
      data: JSON.stringify({
        favicon: {
          contentType: "image/png",
          url: "/assets/default/favicon.png",
        },
        itemsPerPage: 20,
        itemsSortOrder: "newest_first",
        publicBucketUrl: "/media/",
      }),
    },
  ];

  it("accepts the automatic channel and settings bootstrap rows", () => {
    expect(() => validateRemoteRestoreBaselineRepair({
      ...valid,
      applicationRowCounts: {
        ...valid.applicationRowCounts,
        channels: 1,
        settings: 5,
      },
      bootstrapChannelRows,
      bootstrapSettingRows,
    })).not.toThrow();
  });

  it("accepts the canonical automatic settings bootstrap rows", () => {
    const canonicalBootstrapRows = bootstrapSettingRows.map((row) =>
      row.category === "webGlobalSettings"
        ? {
            ...row,
            data: JSON.stringify({
              favicon: {
                contentType: "image/png",
                url: "/assets/default/favicon.png",
              },
              itemsOrder: "desc",
              itemsPerPage: 20,
              itemsSort: "published_at",
              publicBucketUrl: "/media/",
            }),
          }
        : row
    );

    expect(() => validateRemoteRestoreBaselineRepair({
      ...valid,
      applicationRowCounts: {
        ...valid.applicationRowCounts,
        channels: 1,
        settings: 5,
      },
      bootstrapChannelRows,
      bootstrapSettingRows: canonicalBootstrapRows,
    })).not.toThrow();
  });

  const initialPasswordSetup = {
    createdAt: "2026-08-02T20:00:00.000Z",
    email: "owner@example.com",
    expiresAt: "2026-08-02T20:30:00.000Z",
    id: "owner",
    purpose: "initial",
    tokenHash: "a".repeat(64),
    userId: null,
  };

  it("accepts the pending initial password link created during initialization", () => {
    expect(() => validateRemoteRestoreBaselineRepair({
      ...valid,
      applicationRowCounts: {
        ...valid.applicationRowCounts,
        auth_password_setup: 1,
      },
      initialPasswordSetupRows: [initialPasswordSetup],
    })).not.toThrow();
  });

  it.each([
    {
      change: {purpose: "reset"},
      name: "a password reset link",
    },
    {
      change: {tokenHash: "not-a-token-hash"},
      name: "an invalid token hash",
    },
    {
      change: {userId: "existing-owner"},
      name: "an existing owner reference",
    },
  ])("rejects $name as fresh password setup state", ({change}) => {
    expect(() => validateRemoteRestoreBaselineRepair({
      ...valid,
      applicationRowCounts: {
        ...valid.applicationRowCounts,
        auth_password_setup: 1,
      },
      initialPasswordSetupRows: [{...initialPasswordSetup, ...change}],
    })).toThrow("not the one-time initial login record");
  });

  it("rejects initial password setup when built-in login is disabled", () => {
    expect(() => validateRemoteRestoreBaselineRepair({
      ...valid,
      allowInitialPasswordSetup: false,
      applicationRowCounts: {
        ...valid.applicationRowCounts,
        auth_password_setup: 1,
      },
      initialPasswordSetupRows: [initialPasswordSetup],
    })).toThrow("not the one-time initial login record");
  });

  it("rejects a modified bootstrap setting", () => {
    expect(() => validateRemoteRestoreBaselineRepair({
      ...valid,
      applicationRowCounts: {
        ...valid.applicationRowCounts,
        channels: 1,
        settings: 5,
      },
      bootstrapChannelRows,
      bootstrapSettingRows: bootstrapSettingRows.map((row) =>
        row.category === "access"
          ? {category: "access", data: JSON.stringify({currentPolicy: "offline"})}
          : row
      ),
    })).toThrow("not the automatic bootstrap settings");
  });

  it.each([
    {
      change: {applicationTables: applicationTables.slice(1)},
      message: "Missing tables",
      name: "a missing application table",
    },
    {
      change: {appliedMigrations: ["0001.sql"]},
      message: "migration ledger is not at",
      name: "a migration ledger behind the checkout",
    },
    {
      change: {currentIndexes: []},
      message: "indexes do not match",
      name: "a missing index",
    },
    {
      change: {
        applicationRowCounts: {
          ...valid.applicationRowCounts,
          items: 1,
        },
      },
      message: "contains application data in: items",
      name: "application data",
    },
    {
      change: {installationInstanceIds: ["another-instance"]},
      message: "installation identity does not match",
      name: "a different installation identity",
    },
    {
      change: {r2ObjectCount: 1},
      message: "R2 bucket is not empty",
      name: "an R2 object",
    },
  ])("rejects $name", ({change, message}) => {
    expect(() => validateRemoteRestoreBaselineRepair({...valid, ...change}))
      .toThrow(message);
  });
});

describe("snapshot archive validation", () => {
  it("round-trips a checksummed archive and rejects corrupted payloads", async () => {
    const source = await temporaryDirectory("microfeed-snapshot-test-");
    await mkdir(path.join(source, "database"));
    await mkdir(path.join(source, "media"));
    await writeFile(path.join(source, "database", "schema.sql"), "CREATE TABLE channels(id TEXT);\n");
    await writeFile(path.join(source, "database", "data.sql"), "\n");
    await writeFile(path.join(source, "media", "00000001"), "media-body");
    const migrations = await repositoryMigrations();
    const manifest: SnapshotManifest = {
      createdAt: "2026-08-01T00:00:00.000Z",
      database: {
        data: {
          path: "database/data.sql",
          sha256: await sha256File(path.join(source, "database", "data.sql")),
        },
        migrations: migrations.slice(0, 1),
        rowCounts: {channels: 0},
        schema: {
          path: "database/schema.sql",
          sha256: await sha256File(path.join(source, "database", "schema.sql")),
        },
        tables: {
          durable: ["channels"],
          ephemeral: [],
          internal: [],
          targetSpecific: [],
        },
      },
      format: SNAPSHOT_FORMAT,
      media: {
        objectCount: 1,
        objects: [{
          archivePath: "media/00000001",
          customMetadata: {source: "fixture"},
          etag: "etag",
          httpMetadata: {contentType: "text/plain"},
          key: "production/example.txt",
          sha256: createHash("sha256").update("media-body").digest("hex"),
          size: 10,
          storageClass: "Standard",
          uploaded: "2026-08-01T00:00:00.000Z",
        }],
        totalBytes: 10,
      },
      source: {
        databaseName: "source-db",
        deploymentEnvironment: "production",
        instanceName: "source",
        projectName: "source",
        r2BucketName: "source-media",
      },
      version: SNAPSHOT_VERSION,
    };
    await writeSnapshotManifest(source, manifest);
    const archive = path.join(await temporaryDirectory("microfeed-archive-"), "backup.tar.gz");
    await createSnapshotArchive(source, archive);
    const extracted = await temporaryDirectory("microfeed-extracted-");
    await expect(extractSnapshotArchive(archive, extracted)).resolves.toMatchObject({
      manifest: {format: SNAPSHOT_FORMAT, version: SNAPSHOT_VERSION},
    });

    await writeFile(path.join(source, "media", "00000001"), "corrupt");
    const corruptArchive = path.join(
      await temporaryDirectory("microfeed-corrupt-archive-"),
      "backup.tar.gz",
    );
    await createSnapshotArchive(source, corruptArchive);
    await expect(extractSnapshotArchive(
      corruptArchive,
      await temporaryDirectory("microfeed-corrupt-extracted-"),
    )).rejects.toThrow("checksum failed");
  });

  it("rejects traversal, absolute, and undeclared archive paths", () => {
    expect(() => assertSafeArchivePath("../secret")).toThrow("Unsafe path");
    expect(() => assertSafeArchivePath("/absolute")).toThrow("Unsafe path");
    expect(() => assertSafeArchivePath("media/not-an-object-name")).toThrow(
      "Unexpected path",
    );
  });

  it("builds D1-managed imports that restore source state and rewrite target identity", () => {
    const sql = buildRestoreSql({
      currentApplicationTables: ["new_table"],
      dataSql: "BEGIN TRANSACTION;\nINSERT INTO settings VALUES ('webGlobalSettings', '{}', NULL, NULL);\nCOMMIT;",
      schemaSql: "BEGIN TRANSACTION;\nCREATE TABLE settings(category TEXT PRIMARY KEY, data TEXT, created_at TEXT, updated_at TEXT);\nCREATE TABLE microfeed_installation(id TEXT PRIMARY KEY, instanceId TEXT);\nCOMMIT;",
      snapshotApplicationTables: ["settings", "microfeed_installation"],
    });
    expect(sql).toContain("PRAGMA defer_foreign_keys=TRUE;");
    expect(sql).not.toContain("BEGIN TRANSACTION;");
    expect(sql).not.toContain("COMMIT;");
    expect(sql).toContain('DROP TABLE IF EXISTS "new_table"');
    expect(sql).not.toContain("target-instance");
    const finalization = buildRestoreFinalizationSql("target-instance");
    expect(finalization).not.toContain("BEGIN TRANSACTION;");
    expect(finalization).not.toContain("COMMIT;");
    expect(finalization).toContain("target-instance");
    expect(finalization).toContain("'$.publicBucketUrl', '/media/'");
    expect(finalization).toContain('DELETE FROM "auth_session"');
    expect(finalization).toContain('DELETE FROM "item_create_idempotency"');
    expect(finalization).toContain('DELETE FROM "oauth_access_token"');
    expect(finalization).toContain('INSERT INTO "oauth_client"');
  });

  it("finalizes target identity and clears every ephemeral table", async () => {
    const database = new DatabaseSync(":memory:");
    const migrations = await repositoryMigrations();
    createMigrationLedger(database);
    await applyMigrationRange(database, migrations, 0, migrations.length);
    insertRepresentativeData(database, migrations.length);
    database.exec(`
      INSERT INTO auth_session
        (id, expiresAt, token, createdAt, updatedAt, userId)
      VALUES
        ('session', '2027-01-01', 'token', '2026-01-01', '2026-01-01', 'owner');
      INSERT INTO auth_verification
        (id, identifier, value, expiresAt, createdAt, updatedAt)
      VALUES
        ('verification', 'owner', 'secret', '2027-01-01', '2026-01-01', '2026-01-01');
      INSERT INTO auth_rate_limit (id, key, count, lastRequest)
      VALUES ('rate', 'owner', 1, 1);
      INSERT INTO auth_password_setup
        (id, purpose, email, userId, tokenHash, createdAt, expiresAt)
      VALUES
        ('owner', 'reset', 'owner@example.com', 'owner', 'hash',
         '2026-01-01', '2027-01-01');
      INSERT INTO item_create_idempotency
        (key_hash, request_hash, item_id, created_at_ms, completed_at_ms)
      VALUES
        ('key-hash', 'request-hash', 'reserved-id', 1, 2);
      INSERT INTO microfeed_installation (id, instanceId)
      VALUES ('installation', 'source-instance');
    `);

    database.exec(buildRestoreFinalizationSql("target-instance"));

    for (const table of [
      "auth_session",
      "auth_verification",
      "auth_rate_limit",
      "auth_password_setup",
      "item_create_idempotency",
    ]) {
      expect(database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get())
        .toEqual({count: 0});
    }
    expect(database.prepare(
      "SELECT clientId, redirectUris, requirePKCE FROM oauth_client",
    ).all()).toEqual([{
      clientId: "microfeed-cli",
      redirectUris: '["http://127.0.0.1:8977/callback"]',
      requirePKCE: 1,
    }]);
    expect(database.prepare(
      "SELECT instanceId FROM microfeed_installation",
    ).get()).toEqual({instanceId: "target-instance"});
    expect(database.prepare(
      "SELECT json_extract(data, '$.publicBucketUrl') AS url FROM settings " +
        "WHERE category = 'webGlobalSettings'",
    ).get()).toEqual({url: "/media/"});
    expect(database.prepare(
      "SELECT password FROM auth_account WHERE id = 'credential'",
    ).get()).toEqual({password: "password-hash"});
    database.close();
  });

  it("restores local R2 bodies and metadata into Wrangler's persistence layout", async () => {
    const directory = await temporaryDirectory("microfeed-local-r2-");
    const persistence = path.join(directory, "local-state");
    await mkdir(path.join(directory, "media"), {recursive: true});
    await writeFile(path.join(directory, "media", "00000001"), "local media");
    const config: MicrofeedConfig = {
      accountId: null,
      adminPath: "admin",
      completedSteps: [],
      customDomain: null,
      d1: {id: "local", name: "local-db", reuse: false},
      deploymentUrl: "http://localhost:4321",
      hosting: "local",
      instanceId: "local-instance",
      instanceName: "local-restore",
      projectName: "local-restore",
      r2: {name: "local-media", reuse: false, setupMode: "automatic"},
    };
    await restoreLocalMedia(config, directory, persistence, [{
      archivePath: "media/00000001",
      customMetadata: {owner: "快照"},
      etag: null,
      httpMetadata: {
        cacheExpiry: "2026-09-01T00:00:00.000Z",
        contentType: "text/plain",
      },
      key: "production/你好.txt",
      sha256: createHash("sha256").update("local media").digest("hex"),
      size: 11,
      storageClass: "Standard",
      uploaded: null,
    }]);

    const miniflare = new Miniflare({
      defaultPersistRoot: path.join(persistence, "v3"),
      modules: true,
      r2Buckets: {MEDIA_BUCKET: config.r2.name},
      script: "export default {fetch() { return new Response(null, {status: 404}); }};",
    });
    try {
      const bucket = await miniflare.getR2Bucket("MEDIA_BUCKET") as unknown as {
        get: (key: string) => Promise<{
          customMetadata: Record<string, string>;
          httpMetadata: {cacheExpiry?: Date; contentType?: string};
          text: () => Promise<string>;
        } | null>;
      };
      const object = await bucket.get("production/你好.txt");
      expect(await object?.text()).toBe("local media");
      expect(object?.httpMetadata.contentType).toBe("text/plain");
      expect(object?.httpMetadata.cacheExpiry?.toISOString()).toBe(
        "2026-09-01T00:00:00.000Z",
      );
      expect(object?.customMetadata).toEqual({owner: "快照"});
    } finally {
      await miniflare.dispose();
    }
  });
});
