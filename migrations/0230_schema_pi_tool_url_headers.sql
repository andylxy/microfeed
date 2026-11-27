-- 0230_schema_pi_tool_url_headers.sql
--
-- ADR-0103：Pi 工具 url + 自定义 header 外置——照 ADR-0082/ADR-0102 把「配置不硬编码」模式
-- 从密钥扩展到 url 与 header，同时给 `pi_tool_registry` 补 ext1-10 通用兜底槽。
--
-- ## 加 12 列 = 2 配置专用列 + ext1-10 兜底
-- `base_url`（明文，仅 https，复用 `isSafePiProviderUrl` 校验）：照 `pi_ai_provider.base_url`
-- 先例（0205:192），url 不是机密且要参与 SSRF 的 https 校验，故明文。
-- `headers_cipher`（AES-GCM 密文 JSON，形如 `{名字: 单值密文}`）：header **值**常带 token
-- 属机密，照 key 模式加密存；**名字就是该 JSON 的键**，回显时读键即可，不另存名字列——
-- 两处各存一份名字会让清单与密文对象有机会对不上。
-- `ext1`~`ext10`：照 `pi_ai_provider`/`pi_task` 的「ext1~ext10 预留」范式（0205:10），
-- 兜「未预见配置」。使用约定见 ADR-0103 D3：只兜未预见配置、已知配置（key/url/header）一律
-- 走专用列禁塞 ext 槽；用某 ext 槽前必须先在本 ADR 记录「extN = 什么用途」；不建索引、不参与
-- 装配门控。
--
-- ## 旧行
-- SQLite 的 ADD COLUMN 不带 NOT NULL / DEFAULT，存量行 12 列均 NULL。读路径把 NULL 当
-- 「未配置」：装配门控按敏感度分流（ADR-0103 D5）——key/header 声明在册且缺失则跳过，
-- url 声明在册但空则工具照常注册、工具内回落代码默认值。现有工具无 url/header 声明需求
-- （除 weatherCurrent 声明 url），行为向后兼容。本迁移不动其它列、不动任何数据行。
--
-- ## 执行顺序
-- 12 条独立 ALTER TABLE ADD COLUMN，无索引/触发器依赖这些列，顺序不影响结果。
--
-- ## rollback:
--   ALTER TABLE pi_tool_registry DROP COLUMN base_url;
--   ALTER TABLE pi_tool_registry DROP COLUMN headers_cipher;
--   ALTER TABLE pi_tool_registry DROP COLUMN ext1;
--   ALTER TABLE pi_tool_registry DROP COLUMN ext2;
--   ALTER TABLE pi_tool_registry DROP COLUMN ext3;
--   ALTER TABLE pi_tool_registry DROP COLUMN ext4;
--   ALTER TABLE pi_tool_registry DROP COLUMN ext5;
--   ALTER TABLE pi_tool_registry DROP COLUMN ext6;
--   ALTER TABLE pi_tool_registry DROP COLUMN ext7;
--   ALTER TABLE pi_tool_registry DROP COLUMN ext8;
--   ALTER TABLE pi_tool_registry DROP COLUMN ext9;
--   ALTER TABLE pi_tool_registry DROP COLUMN ext10;
--   回滚只删列，密文不可恢复（加密存储不可逆，同 ADR-0082 物理删口径）。

ALTER TABLE pi_tool_registry ADD COLUMN base_url TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN headers_cipher TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext1 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext2 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext3 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext4 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext5 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext6 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext7 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext8 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext9 TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN ext10 TEXT;
