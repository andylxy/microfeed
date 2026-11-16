-- 0203_seed_pi.sql
--
-- Pi 助手模块（ADR-0077）一期地基：会话元数据表 pi_session + 后台菜单行 +
-- 权限树节点（1 page + 2 code 叶子）。对话 transcript 由 Pi DO 自己的 SQLite
-- 承载，不在 D1；这里只存跨会话可见的元数据。
--
-- ## 列约定（与 docs/zh/08-db-schema.md 一致）
-- id = randomShortUUID() 的 11 字符短串；owner_user_id 账号隔离；
-- created_at / updated_at 由应用写入 nowIso()（UTC 秒精度，不混用
-- CURRENT_TIMESTAMP，避免同秒倒挂）；deleted_at 软删判据；ext1~ext10 预留。
--
-- do_name 是 DO 名（PI_DO_NAME_PREFIX + id 拼成），UNIQUE 保证一个会话一个 DO；
-- last_operation_id 提交回执（D1 写失败时陈旧 1 值，客户端改由 watch live state 判）；
-- deleting 是物删在途栅栏（1 时 state/prompt ajax 返回 409，不触达 DO）；
-- transcript_epoch = 会话创建时 Date.now() 毫秒，写入 DO 自身 meta 表，
-- 快照恢复后与 D1 值比对，不等即 transcriptMissing 409（fail-open 守卫第二判据）。
--
-- ## 权限树节点（侧栏唯一来源）
-- ext_menu 已由 0168 删除（ADR-0057），侧栏自 0133 起只读 ext_permission_nodes。
-- 本迁移只写 1 个 page 节点 + 2 个 code 叶子，不写已不存在的 ext_menu。
-- page 节点 name_zh/name_en 是 i18n 文案的冗余副本（menu.item.pi），
-- admin-menu.test 双语断言守住两侧不漂移。
-- 0133 触发器要求 entry_code 非空时必须带非空 path，故 page 节点写 path='pi'。
-- sort=118：group_content 下实测最大 117（pn_page_content_api），0 处占用。
--
-- type = seed（建表 + 初始菜单/节点，豁免 rollback）。

CREATE TABLE IF NOT EXISTS pi_session (
  id                VARCHAR(11) PRIMARY KEY,
  owner_user_id     TEXT NOT NULL,
  title             TEXT NOT NULL DEFAULT '',
  do_name           TEXT NOT NULL UNIQUE,
  model_id          TEXT,
  last_operation_id TEXT,
  deleting          INTEGER NOT NULL DEFAULT 0,
  transcript_epoch  INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  deleted_at        TEXT,
  ext1              TEXT,
  ext2              TEXT,
  ext3              TEXT,
  ext4              TEXT,
  ext5              TEXT,
  ext6              TEXT,
  ext7              TEXT,
  ext8              TEXT,
  ext9              TEXT,
  ext10             TEXT
);

CREATE INDEX IF NOT EXISTS pi_session_do_name ON pi_session (do_name);
CREATE INDEX IF NOT EXISTS pi_session_owner ON pi_session (owner_user_id, deleted_at, updated_at, id);
CREATE INDEX IF NOT EXISTS pi_session_updated ON pi_session (updated_at);

INSERT OR IGNORE INTO ext_permission_nodes
  (id, code, kind, parent_code, sort, audience, path, entry_code, permission_code, name_zh, name_en, icon, i18n_key, is_visible, source, created_at_ms) VALUES
  ('pn_content_pi', 'page_pi', 'page', 'group_content', 118, 'desktop', 'pi', 'content:pi:read', NULL, 'Pi 助手', 'Pi Assistant', 'bot', 'menu.item.pi', 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_content_pi_read', 'content:pi:read', 'code', 'page_pi', 0, 'desktop', NULL, NULL, 'content:pi:read', NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_content_pi_manage', 'content:pi:manage', 'code', 'page_pi', 1, 'desktop', NULL, NULL, 'content:pi:manage', NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
