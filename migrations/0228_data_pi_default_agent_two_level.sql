-- 0228_data_pi_default_agent_two_level.sql
--
-- ADR-0101：默认助手纳入两级工具管理，取消 ADR-0099 D2 的 `tool_scope='all'` 特例。
--
-- 背景：0222 插的默认行 `tool_names='[]'`、`tool_scope='all'`，读侧忽略 tool_names
-- 取全量 21。管理员在 agents 页勾选对默认助手不生效，是两级模型唯一例外。用户
-- 2026-11-26 明令「默认助手也必须走第二级，不可例外」。
--
-- **为什么必须同时填 tool_names**：只删读侧分支不迁数据的话，存量站点升级后默认行
-- 的 tool_names 仍是 '[]'，默认助手立刻变成零工具——所有新会话第一次对话没有任何
-- 工具，是破坏性变更。所以这里把 21 个工具名固化进 tool_names，转成 'custom'，
-- 升级前后行为等价（都是全量 21）。
--
-- **WHERE 条件**：只改仍是 `tool_scope='all'` 的种子行。已显式改过工具的默认行
-- （'custom'）是运营数据，不覆盖；条件同时让迁移天然幂等，重复执行不生效。
--
-- **名单口径**：21 名逐字取自 `src/server/pi/tools/registry.ts` 的 PI_TOOL_NAMES
-- （2026-11-26 时点）。此后新增工具默认助手不再自动获得，需管理员在 agents 页勾一次
-- ——这是「纳入第二级」的代价，与普通预设显式改过的行为一致。
--
-- type = data。
-- rollback:
--   UPDATE pi_agent_preset
--   SET tool_names = '[]', tool_scope = 'all'
--   WHERE default_key = 'default' AND tool_scope = 'custom'
--     AND tool_names = '["timeNow","catalogSearchBooks","catalogGetBook","catalogListChapters","catalogGetReceipt","catalogGetFang","catalogGetFangBody","catalogGetYao","factSearch","factGet","noteSearch","noteGet","taskList","ruleList","writeFact","writeFactCorrect","writeNote","writeTask","writeTaskComplete","proposeRuleChange","proposeTaskComplete"]';

UPDATE pi_agent_preset
SET tool_names = '["timeNow","catalogSearchBooks","catalogGetBook","catalogListChapters","catalogGetReceipt","catalogGetFang","catalogGetFangBody","catalogGetYao","factSearch","factGet","noteSearch","noteGet","taskList","ruleList","writeFact","writeFactCorrect","writeNote","writeTask","writeTaskComplete","proposeRuleChange","proposeTaskComplete"]',
    tool_scope = 'custom',
    updated_at = strftime('%Y-%m-%d %H:%M:%S', 'now')
WHERE default_key = 'default'
  AND tool_scope = 'all';
