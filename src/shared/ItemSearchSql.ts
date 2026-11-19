// 后台事件源 typeahead 的专用 FTS 表，同样是派生数据，快照导出时一并排除。
// 表名在此单点定义：语句文本里用模板插值引用它——派生表不在本地门禁库里，
// 直写表名会让 check-d1-scan 的 EXPLAIN 报 no such table，插值则由 canPlan
// 判为动态名字并计入 skipped；快照排除名单也由这个常量派生。
// 站点全文搜索表族（site_search_*）已于迁移 0151 整体退役（ADR-0051）。
export const ADMIN_TYPEAHEAD_TABLE = "ext_admin_typeahead";

// 挂在主表 items 上的三个同步触发器共用的名字前缀，快照导出时同样排除。
export const ADMIN_TYPEAHEAD_TRIGGER_PREFIX = "items_admin_typeahead_";

export const ADMIN_TYPEAHEAD_VIRTUAL_TABLE_PREFIXES = [
  ADMIN_TYPEAHEAD_TABLE,
] as const;

// Pi 助手（ADR-0077）记忆/笔记的派生 FTS5：external content 模式挂在 pi_fact /
// pi_note 上，同样单点定义表名（d1scan 动态名字、快照按前缀剔除）。
export const PI_FACT_FTS_TABLE = "pi_fact_fts";
export const PI_NOTE_FTS_TABLE = "pi_note_fts";

// Portable-snapshot code uses this for its derived-table exclusion list.
// item_search_* 与 site_search_* 两族都列进来：前者是统一改名前的旧前缀，
// 后者是 0151 已退役的族——两者都只可能出现在「迁移重放到 0151 之前」的库与
// 老快照里，快照导出必须照样排除它们的影子表，否则虚拟表与显式影子表会撞名。
export const ITEM_SEARCH_VIRTUAL_TABLE_PREFIXES = [
  ...ADMIN_TYPEAHEAD_VIRTUAL_TABLE_PREFIXES,
  "item_search_exact",
  "item_search_title_trigram",
  "site_search_exact",
  "site_search_title_trigram",
  // Pi 助手记忆/笔记的派生 FTS5（ADR-0077）：external content 表，可随时重建，
  // 快照导出必须按前缀剔除，否则恢复时虚拟表与影子表撞名。
  PI_FACT_FTS_TABLE,
  PI_NOTE_FTS_TABLE,
] as const;

// 后台事件源 typeahead 的专用索引：把 `标题 + 空格 + lower(id)` 逐字切成空格分隔的
// token 存进 unicode61 FTS5，查询侧用短语 `MATCH '"黄 芪"'` 表达子串语义。
// d1scan:ignore 重建时清表并从 items 兜底回填本就是整表操作，索引无解
export const CREATE_ADMIN_TYPEAHEAD_INDEX_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS ext_admin_typeahead USING fts5(
  haystack,
  content_id UNINDEXED,
  tokenize = 'unicode61'
);
CREATE TRIGGER IF NOT EXISTS items_admin_typeahead_after_insert
AFTER INSERT ON items
WHEN NEW.status != 3
BEGIN
  INSERT INTO ext_admin_typeahead(rowid, haystack, content_id)
  SELECT (SELECT COALESCE(MAX(rowid), 0) + 1 FROM ext_admin_typeahead),
         (WITH RECURSIVE
            src(t) AS (SELECT COALESCE(json_extract(NEW.data, '$.title'), '') || ' ' || lower(NEW.id)),
            chars(t, i, ch) AS (
              SELECT t, 1, substr(t, 1, 1) FROM src WHERE t <> ''
              UNION ALL
              SELECT t, i + 1, substr(t, i + 1, 1) FROM chars WHERE i < length(t)
            )
          SELECT group_concat(ch, ' ') FROM chars),
         NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS items_admin_typeahead_after_update
AFTER UPDATE ON items
BEGIN
  DELETE FROM ext_admin_typeahead WHERE content_id = OLD.id;
  INSERT INTO ext_admin_typeahead(rowid, haystack, content_id)
  SELECT (SELECT COALESCE(MAX(rowid), 0) + 1 FROM ext_admin_typeahead),
         (WITH RECURSIVE
            src(t) AS (SELECT COALESCE(json_extract(NEW.data, '$.title'), '') || ' ' || lower(NEW.id)),
            chars(t, i, ch) AS (
              SELECT t, 1, substr(t, 1, 1) FROM src WHERE t <> ''
              UNION ALL
              SELECT t, i + 1, substr(t, i + 1, 1) FROM chars WHERE i < length(t)
            )
          SELECT group_concat(ch, ' ') FROM chars),
         NEW.id
  WHERE NEW.status != 3;
END;
CREATE TRIGGER IF NOT EXISTS items_admin_typeahead_after_delete
AFTER DELETE ON items
BEGIN
  DELETE FROM ext_admin_typeahead WHERE content_id = OLD.id;
END;
DELETE FROM ext_admin_typeahead;
INSERT INTO ext_admin_typeahead(rowid, haystack, content_id)
WITH RECURSIVE
src(id, t) AS (
  SELECT id, COALESCE(json_extract(data, '$.title'), '') || ' ' || lower(id)
  FROM items WHERE status != 3
),
chars(id, t, i, ch) AS (
  SELECT id, t, 1, substr(t, 1, 1) FROM src WHERE t <> ''
  UNION ALL
  SELECT id, t, i + 1, substr(t, i + 1, 1) FROM chars WHERE i < length(t)
)
SELECT ROW_NUMBER() OVER (ORDER BY id), group_concat(ch, ' '), id FROM chars GROUP BY id;
`;

export const DROP_ADMIN_TYPEAHEAD_INDEX_SQL = `
DROP TRIGGER IF EXISTS items_admin_typeahead_after_insert;
DROP TRIGGER IF EXISTS items_admin_typeahead_after_update;
DROP TRIGGER IF EXISTS items_admin_typeahead_after_delete;
DROP TABLE IF EXISTS ext_admin_typeahead;
`;

// Pi 助手记忆/笔记的派生 FTS5（ADR-0077）。
//
// 不用 external content：unicode61 把整段连续中文切成**一个** token，
// `MATCH '黄芪'` 检索不到「黄芪补气」（2026-11-17 实测 0 命中）。改照
// `ext_admin_typeahead` 的 haystack 方案——正文逐字切成空格分隔 token 存索引，
// 查询侧用短语 `MATCH '"黄 芪"'` 表达子串语义（跨字也能命中，无关词 0 命中）。
// 代价：索引体积约为正文的 2 倍（每字一个 token + 空格），可随时 DROP 重建。
// 删除行由 AFTER DELETE 触发器同步清出索引（ADR-0080 物理删除）；查询侧只按
// `status='active'` 过滤退役行（方案 §17-B5）。
// d1scan:ignore 重建时清表并从主表兜底回填本就是整表操作，索引无解
export const CREATE_PI_FTS_INDEX_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS pi_fact_fts USING fts5(
  haystack,
  fact_id UNINDEXED,
  tokenize = 'unicode61'
);
CREATE TRIGGER IF NOT EXISTS pi_fact_fts_after_insert
AFTER INSERT ON pi_fact
BEGIN
  INSERT INTO pi_fact_fts(haystack, fact_id)
  SELECT (WITH RECURSIVE
            src(t) AS (SELECT COALESCE(NEW.content, '') || ' ' || COALESCE(NEW.category, '')),
            chars(t, i, ch) AS (
              SELECT t, 1, substr(t, 1, 1) FROM src WHERE t <> ''
              UNION ALL
              SELECT t, i + 1, substr(t, i + 1, 1) FROM chars WHERE i < length(t)
            )
          SELECT group_concat(ch, ' ') FROM chars),
         NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS pi_fact_fts_after_update
AFTER UPDATE ON pi_fact
BEGIN
  DELETE FROM pi_fact_fts WHERE fact_id = OLD.id;
  INSERT INTO pi_fact_fts(haystack, fact_id)
  SELECT (WITH RECURSIVE
            src(t) AS (SELECT COALESCE(NEW.content, '') || ' ' || COALESCE(NEW.category, '')),
            chars(t, i, ch) AS (
              SELECT t, 1, substr(t, 1, 1) FROM src WHERE t <> ''
              UNION ALL
              SELECT t, i + 1, substr(t, i + 1, 1) FROM chars WHERE i < length(t)
            )
          SELECT group_concat(ch, ' ') FROM chars),
         NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS pi_fact_fts_after_delete
AFTER DELETE ON pi_fact
BEGIN
  DELETE FROM pi_fact_fts WHERE fact_id = OLD.id;
END;

CREATE VIRTUAL TABLE IF NOT EXISTS pi_note_fts USING fts5(
  haystack,
  note_id UNINDEXED,
  tokenize = 'unicode61'
);
CREATE TRIGGER IF NOT EXISTS pi_note_fts_after_insert
AFTER INSERT ON pi_note
BEGIN
  INSERT INTO pi_note_fts(haystack, note_id)
  SELECT (WITH RECURSIVE
            src(t) AS (SELECT COALESCE(NEW.title, '') || ' ' || COALESCE(NEW.content, '')),
            chars(t, i, ch) AS (
              SELECT t, 1, substr(t, 1, 1) FROM src WHERE t <> ''
              UNION ALL
              SELECT t, i + 1, substr(t, i + 1, 1) FROM chars WHERE i < length(t)
            )
          SELECT group_concat(ch, ' ') FROM chars),
         NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS pi_note_fts_after_update
AFTER UPDATE ON pi_note
BEGIN
  DELETE FROM pi_note_fts WHERE note_id = OLD.id;
  INSERT INTO pi_note_fts(haystack, note_id)
  SELECT (WITH RECURSIVE
            src(t) AS (SELECT COALESCE(NEW.title, '') || ' ' || COALESCE(NEW.content, '')),
            chars(t, i, ch) AS (
              SELECT t, 1, substr(t, 1, 1) FROM src WHERE t <> ''
              UNION ALL
              SELECT t, i + 1, substr(t, i + 1, 1) FROM chars WHERE i < length(t)
            )
          SELECT group_concat(ch, ' ') FROM chars),
         NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS pi_note_fts_after_delete
AFTER DELETE ON pi_note
BEGIN
  DELETE FROM pi_note_fts WHERE note_id = OLD.id;
END;

INSERT INTO pi_fact_fts(haystack, fact_id)
WITH RECURSIVE
src(id, t) AS (
  SELECT id, COALESCE(content, '') || ' ' || COALESCE(category, '') FROM pi_fact
),
chars(id, t, i, ch) AS (
  SELECT id, t, 1, substr(t, 1, 1) FROM src WHERE t <> ''
  UNION ALL
  SELECT id, t, i + 1, substr(t, i + 1, 1) FROM chars WHERE i < length(t)
)
SELECT group_concat(ch, ' '), id FROM chars GROUP BY id;

INSERT INTO pi_note_fts(haystack, note_id)
WITH RECURSIVE
src(id, t) AS (
  SELECT id, COALESCE(title, '') || ' ' || COALESCE(content, '') FROM pi_note
),
chars(id, t, i, ch) AS (
  SELECT id, t, 1, substr(t, 1, 1) FROM src WHERE t <> ''
  UNION ALL
  SELECT id, t, i + 1, substr(t, i + 1, 1) FROM chars WHERE i < length(t)
)
SELECT group_concat(ch, ' '), id FROM chars GROUP BY id;
`;

/**
 * 查询串 → FTS5 短语：逐字空格连接后加双引号。
 *
 * haystack 把正文切成单字 token，`黄芪` 必须写成 `"黄 芪"` 才表示「这两个字相邻」；
 * 直接写 `黄芪` 会被当成同一个 token 而 0 命中（2026-11-17 实测）。空格本身是
 * token 分隔符，从查询里剔掉，避免短语断开。空查询返回空串（调用方须先判空）。
 */
export function toFtsPhrase(query: string): string {
  const chars = [...query].filter((ch) => ch.trim() !== "");
  if (chars.length === 0) return "";
  return `"${chars.join(" ")}"`;
}

export const DROP_PI_FTS_INDEX_SQL = `
DROP TRIGGER IF EXISTS pi_fact_fts_after_insert;
DROP TRIGGER IF EXISTS pi_fact_fts_after_update;
DROP TRIGGER IF EXISTS pi_fact_fts_after_delete;
DROP TABLE IF EXISTS pi_fact_fts;
DROP TRIGGER IF EXISTS pi_note_fts_after_insert;
DROP TRIGGER IF EXISTS pi_note_fts_after_update;
DROP TRIGGER IF EXISTS pi_note_fts_after_delete;
DROP TABLE IF EXISTS pi_note_fts;
`;
