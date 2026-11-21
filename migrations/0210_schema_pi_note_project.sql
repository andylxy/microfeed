-- 0210_schema_pi_note_project.sql
--
-- ADR-0085：Pi 笔记覆盖写入与 projects 资源的数据地基。
--
-- ## 状态
-- projects 是笔记页内的轻量分组资源（talorys Project 四态：active/paused/
-- completed/archived）。pi_note.project_key 已存在（0204，TEXT NOT NULL
-- DEFAULT ''），本迁移不改 pi_note 表结构，只用它存 project id（空串 = No
-- project）。
--
-- ## 幂等
-- 建表 IF NOT EXISTS、种子 INSERT OR IGNORE，可重放（README §4）。
--
-- ## rollback:
--   DROP TABLE IF EXISTS pi_note_project;
--   DELETE FROM ext_permission_nodes WHERE code IN
--     ('content:pi-projects:read', 'content:pi-projects:manage');
--   DELETE FROM ext_permissions WHERE code IN
--     ('content:pi-projects:read', 'content:pi-projects:manage');
--   注意：回滚不会还原 pi_note.project_key 里已写入的 project id。

CREATE TABLE IF NOT EXISTS pi_note_project (
  id            VARCHAR(11) PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS pi_note_project_owner
  ON pi_note_project (owner_user_id, id);

-- projects 权限码：2 个 code 叶子挂 page_pi_notes 下（与 notes 两码同级）。
INSERT OR IGNORE INTO ext_permission_nodes
  (id, code, kind, parent_code, sort, audience, path, entry_code, permission_code, name_zh, name_en, icon, i18n_key, is_visible, source, created_at_ms)
VALUES
  ('pn_pi_projects_read',   'content:pi-projects:read',   'code', 'page_pi_notes', 2, 'desktop', NULL, NULL, 'content:pi-projects:read',   NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_projects_manage', 'content:pi-projects:manage', 'code', 'page_pi_notes', 3, 'desktop', NULL, NULL, 'content:pi-projects:manage', NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000);

-- 权限目录三镜像（与 Constants.ts / rbac/seed.ts 一致，供 yarn rbac:gen replayCatalog 读取）。
INSERT OR IGNORE INTO ext_permissions (id, code, name) VALUES
  ('p_content_pi_projects_read',   'content:pi-projects:read',   'Pi 项目查看'),
  ('p_content_pi_projects_manage', 'content:pi-projects:manage', 'Pi 项目维护');
