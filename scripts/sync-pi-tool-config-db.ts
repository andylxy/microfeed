/**
 * Pi 工具注册表的数据完整性同步（用户 2026-11-27「结构统一」要求）。
 *
 * 22 个对话工具每个都要在 `pi_tool_registry` 有一行，四类配置字段
 * （`api_key_cipher` / `api_key_hint` / `base_url` / `headers_cipher`）都要有值。
 * 缺行补行、NULL 补空串；空串与 NULL 在读路径里都表示「未配置」，故补齐不改变行为。
 *
 * 用法：
 *   yarn pi:config-db-sync --db <path>             写库补齐
 *   yarn pi:config-db-sync --db <path> --check     只读检查（有缺漏退出码 1）
 *   yarn pi:config-db-sync --instance <name>       自动定位实例业务库
 *
 * 退出码：0 无缺漏或已补齐 / 1 `--check` 发现缺漏 / 2 前置不满足（库或表不存在）。
 * `yarn manage dev` 在应用迁移后自动调用写库模式，无需手工执行。
 */
import {DatabaseSync} from "node:sqlite";
import {existsSync, readdirSync, statSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {nowIso} from "../src/shared/DateTime";
import {PI_TOOL_NAMES} from "../src/server/pi/tools/registry";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

/** 需要保证「非 NULL」的四类配置列。 */
const CONFIG_COLUMNS = [
  "api_key_cipher",
  "api_key_hint",
  "base_url",
  "headers_cipher",
] as const;

/** 0225 的 3 列 + 0229 的 2 列 + 0230 的 12 列 = 17 列（迁移文件的目标形状）。 */
const EXPECTED_COLUMNS = new Set([
  "name",
  "enabled",
  "updated_at",
  ...CONFIG_COLUMNS,
  ...Array.from({length: 10}, (_, index) => `ext${index + 1}`),
]);

export interface SyncResult {
  /** 补齐前行数。 */
  readonly rowsBefore: number;
  /** 补齐后行数。 */
  readonly rowsAfter: number;
  /** 新增的行数。 */
  readonly inserted: number;
  /** 由 NULL 改成空串的字段数。 */
  readonly cellsFilled: number;
  /** 不在 22 工具名单里的残留行（只报，不删，避免误删用户配置）。 */
  readonly unknownNames: string[];
  /** 不在迁移目标形状里的列（只报，不删，DROP COLUMN 需要单独迁移）。 */
  readonly orphanColumns: string[];
}

function collectDbFiles(directory: string): string[] {
  const d1 = path.join(directory, "v3", "d1", "miniflare-D1DatabaseObject");
  if (!existsSync(d1)) return [];
  return readdirSync(d1)
    .filter((name) => name.endsWith(".sqlite"))
    .map((name) => path.join(d1, name));
}

/**
 * 多 sqlite 并存时按 `docs/agents/project-notes.md`「本地 D1 与同步」的口径选业务库：
 * 排除 metadata.sqlite 与 0 字节文件，按 `d1_migrations` 记录数取最大者；记录数相同时
 * 再按文件大小决胜。体积不能直接当判据——大表数据多的旧库可能迁移反而落后。
 */
function pickBusinessDb(files: string[]): string | null {
  const ranked = files
    .filter((file) => !file.endsWith("metadata.sqlite"))
    .filter((file) => statSync(file).size > 0)
    .map((file) => {
      const db = new DatabaseSync(file, {readOnly: true});
      let migrations: number;
      try {
        const row = db.prepare("SELECT COUNT(*) AS total FROM d1_migrations").get() as
          | {total: number}
          | undefined;
        migrations = row?.total ?? 0;
      } finally {
        db.close();
      }
      return {file, migrations, size: statSync(file).size};
    })
    .sort((left, right) => right.migrations - left.migrations || right.size - left.size);
  return ranked[0]?.file ?? null;
}

/**
 * 从持久化根目录（即 `localPersistencePath(config)` 返回的 `<实例>/local-state`）找业务库。
 */
export function findBusinessDbPath(persistTo: string): string | null {
  return pickBusinessDb(collectDbFiles(persistTo));
}

function resolveDbPath(): string | null {
  const fromEnv = process.env.MICROFEED_GATE_DB;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const dbIndex = process.argv.findIndex((argument) => argument === "--db" || argument === "-d");
  if (dbIndex >= 0 && process.argv[dbIndex + 1]) {
    const candidate = process.argv[dbIndex + 1]!;
    if (existsSync(candidate)) return candidate;
  }

  const base = path.join(repositoryRoot, ".microfeed", "instances");
  const instanceIndex = process.argv.findIndex(
    (argument) => argument === "--instance" || argument === "-i",
  );
  if (instanceIndex >= 0 && process.argv[instanceIndex + 1]) {
    return findBusinessDbPath(path.join(base, process.argv[instanceIndex + 1]!, "local-state"));
  }
  if (existsSync(base)) {
    const all = readdirSync(base).flatMap((instance) =>
      collectDbFiles(path.join(base, instance, "local-state")),
    );
    return pickBusinessDb(all);
  }
  return null;
}

/**
 * 同步一张本地 D1 库。返回量化结果；缺表或缺列时抛错（fast-fail，调用方决定退出码）。
 */
export function syncPiToolRegistry(dbPath: string, check = false): SyncResult {
  const db = new DatabaseSync(dbPath, {readOnly: check});
  try {
    const table = db.prepare(
      "SELECT COUNT(*) AS total FROM sqlite_master WHERE type = 'table' AND name = 'pi_tool_registry'",
    ).get() as {total: number} | undefined;
    if (!table || table.total === 0) {
      throw new Error(`库 ${dbPath} 里没有 pi_tool_registry 表，先应用 0225/0229/0230 迁移。`);
    }

    const columns = (db.prepare("PRAGMA table_info(pi_tool_registry)").all() as {name: string}[])
      .map((row) => row.name);
    const missingColumns = CONFIG_COLUMNS.filter((column) => !columns.includes(column));
    if (missingColumns.length > 0) {
      throw new Error(`pi_tool_registry 缺列 [${missingColumns.join(", ")}]，先应用 0229/0230 迁移。`);
    }

    const rowsBefore = (db.prepare("SELECT COUNT(*) AS total FROM pi_tool_registry").get() as {
      total: number;
    }).total;
    const readRow = db.prepare(
      `SELECT ${CONFIG_COLUMNS.join(", ")} FROM pi_tool_registry WHERE name = ?`,
    );
    let inserted = 0;
    let cellsFilled = 0;

    for (const name of PI_TOOL_NAMES) {
      const row = readRow.get(name) as Record<string, unknown> | undefined;
      if (row === undefined) {
        if (!check) {
          // 新行四个配置列写空串，与「未配置」的读路径口径一致；enabled=1 与代码默认一致。
          db.prepare(
            "INSERT INTO pi_tool_registry " +
              "(name, enabled, updated_at, api_key_cipher, api_key_hint, base_url, headers_cipher) " +
              "VALUES (?, 1, ?, '', '', '', '')",
          ).run(name, nowIso());
        }
        inserted += 1;
        cellsFilled += CONFIG_COLUMNS.length;
        continue;
      }
      for (const column of CONFIG_COLUMNS) {
        if (row[column] !== null) continue;
        if (!check) {
          db.prepare(`UPDATE pi_tool_registry SET ${column} = '' WHERE name = ?`).run(name);
        }
        cellsFilled += 1;
      }
    }

    const known = new Set<string>(PI_TOOL_NAMES);
    const existingNames = (db.prepare("SELECT name FROM pi_tool_registry").all() as {name: string}[])
      .map((row) => row.name);
    const unknownNames = [...new Set(existingNames.filter((name) => !known.has(name)))];

    return {
      rowsBefore,
      rowsAfter: rowsBefore + (check ? 0 : inserted),
      inserted,
      cellsFilled,
      unknownNames,
      orphanColumns: columns.filter((column) => !EXPECTED_COLUMNS.has(column)),
    };
  } finally {
    db.close();
  }
}

function main(): void {
  const check = process.argv.includes("--check");
  const dbPath = resolveDbPath();
  if (!dbPath) {
    console.error("PICFGDB: 没找到本地 D1 业务库，用 --db <path> 或 --instance <name> 指定。");
    process.exit(2);
  }
  let result: SyncResult;
  try {
    result = syncPiToolRegistry(dbPath, check);
  } catch (error) {
    console.error(`PICFGDB: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  const mode = check ? "检查" : "同步";
  console.log(
    `PICFGDB ${mode}: ${result.rowsBefore} -> ${result.rowsAfter} 行（期望 ${PI_TOOL_NAMES.length}），` +
      `补行 ${result.inserted}，补字段 ${result.cellsFilled}，` +
      `残留名 ${result.unknownNames.length}，孤立列 ${result.orphanColumns.length}。`,
  );
  if (result.unknownNames.length > 0) {
    console.log(`PICFGDB 残留工具名: ${result.unknownNames.join(", ")}`);
  }
  if (result.orphanColumns.length > 0) {
    console.log(`PICFGDB 孤立列: ${result.orphanColumns.join(", ")}`);
  }
  if (check && (result.inserted > 0 || result.cellsFilled > 0)) process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
