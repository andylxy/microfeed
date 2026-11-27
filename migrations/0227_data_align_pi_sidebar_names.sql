-- 0227_data_align_pi_sidebar_names.sql
--
-- 把两处 Pi 侧栏节点的冗余名称列对齐 i18n（ADR-0042 D6：页面节点的 `name_zh` /
-- `name_en` 是 `menu.item.*` 文案的冗余副本，侧栏改读节点后这一列就是导航上的字，
-- 两侧一漂移就等于悄悄改了入口名）。用户 2026-11-26 拍板「保留 Pi 自动化」——
-- 即业务叫法以 i18n 为准，改迁移侧数据向它对齐。
--
-- 两处漂移：
--   page_pi_rules   提醒规则 / Reminders        →  Pi 自动化 / Pi Automation
--                   （0206 建页时叫「提醒规则」；该页早已从「提醒器」扩为
--                     提醒 + 周期提醒 + 每日摘要 + 规则执行器，i18n 已改为 Pi 自动化）
--   page_pi_agents  Agent 管理 / Agents         →  Agent 管理 / Agent management
--                   （0219 建页时 en 用的 Agents，i18n 是 Agent management；
--                     zh 两侧本来就一致，只对 en 一处漂移）
--
-- 只改仍是**种子值**的行：运营在「角色管理」页改过的名称属于运行时数据，迁移不覆盖
-- （同 0134 口径，WHERE 里带旧值即天然幂等，重放无副作用）。
--
-- zh / en 拆成独立 UPDATE，不合并成一条：运营可能只改过其中一列（本机实例库就是
-- name_zh 已手工改成「Pi 自动化」而 name_en 还是 Reminders 的半改状态），合并写会把
-- 这种行整条漏掉。
--
-- 不改 0206 / 0219 本身：两者都已执行过，且 0206 是老迁移，回改会破坏已部署库的
-- `d1_migrations` 记账对应关系；改名走新迁移是项目既有做法（0131 / 0134 同款）。
--
-- type = data。
-- rollback:
--   UPDATE ext_permission_nodes
--   SET name_zh = '提醒规则'
--   WHERE code = 'page_pi_rules' AND name_zh = 'Pi 自动化';
--   UPDATE ext_permission_nodes
--   SET name_en = 'Reminders'
--   WHERE code = 'page_pi_rules' AND name_en = 'Pi Automation';
--   UPDATE ext_permission_nodes
--   SET name_en = 'Agents'
--   WHERE code = 'page_pi_agents' AND name_en = 'Agent management';

UPDATE ext_permission_nodes
SET name_zh = 'Pi 自动化'
WHERE code = 'page_pi_rules'
  AND name_zh = '提醒规则';

UPDATE ext_permission_nodes
SET name_en = 'Pi Automation'
WHERE code = 'page_pi_rules'
  AND name_en = 'Reminders';

UPDATE ext_permission_nodes
SET name_en = 'Agent management'
WHERE code = 'page_pi_agents'
  AND name_en = 'Agents';
