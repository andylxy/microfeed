-- 0206_data_split_pi_module.sql
--
-- ADR-0078：把 ADR-0077 的单一 Pi 模块（1 page 节点 + 2 码，9 tab 挤在 PiApp
-- 单组件）拆为「大模块入口 + 9 个独立权限页」。旧 page_pi 降级为嵌套分组
-- group_pi，其下挂 9 个 page 节点（pi/chat…pi/usage），每页独立 :read/:manage
-- 两码（共 18 条），旧 content:pi:read|manage 退役。
--
-- ## 为什么降级要同句清 path + entry_code
-- 0133 的 trg_permission_nodes_entry_needs_path_upd 是 `BEFORE UPDATE OF
-- entry_code, path`，强制「entry_code 非空 ⇒ path 非空」。分组节点不能带
-- path（否则 menuCodeFromNodeCode 会拿它参与 active 判定），故必须同一句把
-- path 与 entry_code 一起置 NULL——若只清 entry_code 留 path、或只清 path，
-- 触发器都会 ABORT。见 plan《已核准的硬约束》①。
--
-- ## 保留运营字段（决策 D4）
-- 只改 code/kind/path/entry_code；name_zh/name_en/icon/i18n_key/is_visible/
-- sort/parent_code 全部沿用（分组名仍「Pi 助手」、icon 仍 bot、sort 仍 118、
-- 父组仍 group_content）。迁移不擅改运营可见面。
--
-- ## code 叶子挂 page 下（ADR-0038）
-- 18 个新 code 叶子各挂自己的 page_pi_<x>，code = permission_code =
-- 'content:pi-<x>:<read|manage>'。旧 2 个 code 叶子随旧码退役 DELETE。
--
-- ## 图标
-- 9 子页 icon 取 MenuIconNames.ts 已注册名（bot 未注册、仅旧 page_pi 用，
-- 新子页不可用）：activity/storage/file-text/list-checks/history/
-- shield-check/eye/key-round/cloud。
--
-- type = data。
-- rollback: 见文件末。顺序是「先把 group_pi 升回 page_pi，再挂旧码叶（parent 指
-- 向已存在的 page_pi），最后删新节点/新码」——先挂旧码叶再改名会让 parent 指向
-- 已不存在的 group_pi，回滚库出现孤儿节点。
-- 幂等：两处节点 INSERT 用 INSERT OR IGNORE（README §4，D1 可能重放）。

-- 1) 旧 page_pi 降级为嵌套分组 group_pi（同句清 path + entry_code 绕触发器）。
UPDATE ext_permission_nodes
SET code = 'group_pi',
    kind = 'group',
    path = NULL,
    entry_code = NULL
WHERE code = 'page_pi';

-- 2) 旧 2 个 code 叶子随旧码退役（挂在被降级的节点下，已无意义）。
DELETE FROM ext_permission_nodes
WHERE code IN ('content:pi:read', 'content:pi:manage');

-- 3) 9 个 page 节点挂 group_pi 下（path = pi/<x>，entry_code = 各自 :read）。
--    INSERT OR IGNORE：数据迁移须可重放（README §4，D1 可能在部分部署重放）。
INSERT OR IGNORE INTO ext_permission_nodes
  (id, code, kind, parent_code, sort, audience, path, entry_code, permission_code, name_zh, name_en, icon, i18n_key, is_visible, source, created_at_ms)
VALUES
  ('pn_pi_chat',      'page_pi_chat',      'page', 'group_pi', 1, 'desktop', 'pi/chat',      'content:pi-chat:read',      NULL, '对话',       'Chat',         'activity',     'menu.item.pi_chat',      1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_memory',    'page_pi_memory',    'page', 'group_pi', 2, 'desktop', 'pi/memory',    'content:pi-memory:read',    NULL, '记忆',       'Memory',       'storage',      'menu.item.pi_memory',    1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_notes',     'page_pi_notes',     'page', 'group_pi', 3, 'desktop', 'pi/notes',     'content:pi-notes:read',     NULL, '笔记',       'Notes',        'file-text',    'menu.item.pi_notes',     1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_tasks',     'page_pi_tasks',     'page', 'group_pi', 4, 'desktop', 'pi/tasks',     'content:pi-tasks:read',     NULL, '任务',       'Tasks',        'list-checks',  'menu.item.pi_tasks',     1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_rules',     'page_pi_rules',     'page', 'group_pi', 5, 'desktop', 'pi/rules',     'content:pi-rules:read',     NULL, '提醒规则',   'Reminders',    'history',      'menu.item.pi_rules',     1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_audit',     'page_pi_audit',     'page', 'group_pi', 6, 'desktop', 'pi/audit',     'content:pi-audit:read',     NULL, '审计日志',   'Audit log',    'shield-check', 'menu.item.pi_audit',     1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_pending',   'page_pi_pending',   'page', 'group_pi', 7, 'desktop', 'pi/pending',   'content:pi-pending:read',   NULL, '规则待确认', 'Pending rules','eye',          'menu.item.pi_pending',   1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_providers', 'page_pi_providers', 'page', 'group_pi', 8, 'desktop', 'pi/providers', 'content:pi-providers:read', NULL, 'AI 提供商',  'AI providers', 'key-round',    'menu.item.pi_providers', 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_usage',     'page_pi_usage',     'page', 'group_pi', 9, 'desktop', 'pi/usage',     'content:pi-usage:read',     NULL, '用量',       'Usage',        'cloud',        'menu.item.pi_usage',     1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000);

-- 4) 18 个 code 叶子各挂 page_pi_<x>（code = permission_code，parent = page）。
INSERT OR IGNORE INTO ext_permission_nodes
  (id, code, kind, parent_code, sort, audience, path, entry_code, permission_code, name_zh, name_en, icon, i18n_key, is_visible, source, created_at_ms)
VALUES
  ('pn_pi_chat_read',      'content:pi-chat:read',      'code', 'page_pi_chat',      0, 'desktop', NULL, NULL, 'content:pi-chat:read',      NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_chat_manage',    'content:pi-chat:manage',    'code', 'page_pi_chat',      1, 'desktop', NULL, NULL, 'content:pi-chat:manage',    NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_memory_read',    'content:pi-memory:read',    'code', 'page_pi_memory',    0, 'desktop', NULL, NULL, 'content:pi-memory:read',    NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_memory_manage',  'content:pi-memory:manage',  'code', 'page_pi_memory',    1, 'desktop', NULL, NULL, 'content:pi-memory:manage',  NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_notes_read',     'content:pi-notes:read',     'code', 'page_pi_notes',     0, 'desktop', NULL, NULL, 'content:pi-notes:read',     NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_notes_manage',   'content:pi-notes:manage',   'code', 'page_pi_notes',     1, 'desktop', NULL, NULL, 'content:pi-notes:manage',   NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_tasks_read',     'content:pi-tasks:read',     'code', 'page_pi_tasks',     0, 'desktop', NULL, NULL, 'content:pi-tasks:read',     NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_tasks_manage',   'content:pi-tasks:manage',   'code', 'page_pi_tasks',     1, 'desktop', NULL, NULL, 'content:pi-tasks:manage',   NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_rules_read',     'content:pi-rules:read',     'code', 'page_pi_rules',     0, 'desktop', NULL, NULL, 'content:pi-rules:read',     NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_rules_manage',   'content:pi-rules:manage',   'code', 'page_pi_rules',     1, 'desktop', NULL, NULL, 'content:pi-rules:manage',   NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_audit_read',     'content:pi-audit:read',     'code', 'page_pi_audit',     0, 'desktop', NULL, NULL, 'content:pi-audit:read',     NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_audit_manage',   'content:pi-audit:manage',   'code', 'page_pi_audit',     1, 'desktop', NULL, NULL, 'content:pi-audit:manage',   NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_pending_read',   'content:pi-pending:read',   'code', 'page_pi_pending',   0, 'desktop', NULL, NULL, 'content:pi-pending:read',   NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_pending_manage', 'content:pi-pending:manage', 'code', 'page_pi_pending',   1, 'desktop', NULL, NULL, 'content:pi-pending:manage', NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_providers_read', 'content:pi-providers:read', 'code', 'page_pi_providers', 0, 'desktop', NULL, NULL, 'content:pi-providers:read', NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_providers_manage','content:pi-providers:manage','code','page_pi_providers', 1, 'desktop', NULL, NULL, 'content:pi-providers:manage',NULL,NULL,NULL,NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_usage_read',     'content:pi-usage:read',     'code', 'page_pi_usage',     0, 'desktop', NULL, NULL, 'content:pi-usage:read',     NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('pn_pi_usage_manage',   'content:pi-usage:manage',   'code', 'page_pi_usage',     1, 'desktop', NULL, NULL, 'content:pi-usage:manage',   NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000);

-- 5) 权限目录三镜像：先 INSERT 18 个新码（name 与 seed.ts 标记区一致，供
--    `yarn rbac:gen` 的 replayCatalog 读到短名），再 DELETE 2 个旧码
--    （旧码未默认授予任何角色，super_admin 走 * 通配，见 ADR-0078）。
INSERT OR IGNORE INTO ext_permissions (id, code, name) VALUES
  ('p_content_pi_chat_read',      'content:pi-chat:read',      'Pi 对话查看'),
  ('p_content_pi_chat_manage',    'content:pi-chat:manage',    'Pi 对话维护'),
  ('p_content_pi_memory_read',    'content:pi-memory:read',    'Pi 记忆查看'),
  ('p_content_pi_memory_manage',  'content:pi-memory:manage',  'Pi 记忆维护'),
  ('p_content_pi_notes_read',     'content:pi-notes:read',     'Pi 笔记查看'),
  ('p_content_pi_notes_manage',   'content:pi-notes:manage',   'Pi 笔记维护'),
  ('p_content_pi_tasks_read',     'content:pi-tasks:read',     'Pi 任务查看'),
  ('p_content_pi_tasks_manage',   'content:pi-tasks:manage',   'Pi 任务维护'),
  ('p_content_pi_rules_read',     'content:pi-rules:read',     'Pi 提醒规则查看'),
  ('p_content_pi_rules_manage',   'content:pi-rules:manage',   'Pi 提醒规则维护'),
  ('p_content_pi_audit_read',     'content:pi-audit:read',     'Pi 审计查看'),
  ('p_content_pi_audit_manage',   'content:pi-audit:manage',   'Pi 审计维护'),
  ('p_content_pi_pending_read',   'content:pi-pending:read',   'Pi 规则待确认查看'),
  ('p_content_pi_pending_manage', 'content:pi-pending:manage', 'Pi 规则待确认维护'),
  ('p_content_pi_providers_read', 'content:pi-providers:read', 'Pi AI 提供商查看'),
  ('p_content_pi_providers_manage','content:pi-providers:manage','Pi AI 提供商维护'),
  ('p_content_pi_usage_read',     'content:pi-usage:read',     'Pi 用量查看'),
  ('p_content_pi_usage_manage',   'content:pi-usage:manage',   'Pi 用量维护');

DELETE FROM ext_permissions
WHERE code IN ('content:pi:read', 'content:pi:manage');

-- rollback:
-- UPDATE ext_permission_nodes
--   SET code = 'page_pi', kind = 'page', path = 'pi', entry_code = 'content:pi:read'
--   WHERE code = 'group_pi';
-- INSERT OR IGNORE INTO ext_permission_nodes
--   (id, code, kind, parent_code, sort, audience, path, entry_code, permission_code, name_zh, name_en, icon, i18n_key, is_visible, source, created_at_ms) VALUES
--   ('pn_content_pi_read', 'content:pi:read', 'code', 'page_pi', 0, 'desktop', NULL, NULL, 'content:pi:read', NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000),
--   ('pn_content_pi_manage', 'content:pi:manage', 'code', 'page_pi', 1, 'desktop', NULL, NULL, 'content:pi:manage', NULL, NULL, NULL, NULL, 1, 'seed', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
-- DELETE FROM ext_permission_nodes WHERE kind='code' AND code LIKE 'content:pi-%';
-- DELETE FROM ext_permission_nodes WHERE kind='page' AND code LIKE 'page_pi_%';
-- DELETE FROM ext_permissions WHERE code LIKE 'content:pi-%';
-- INSERT OR IGNORE INTO ext_permissions (id, code, name) VALUES ('p_content_pi_read', 'content:pi:read', 'Pi 助手查看'), ('p_content_pi_manage', 'content:pi:manage', 'Pi 助手维护');
