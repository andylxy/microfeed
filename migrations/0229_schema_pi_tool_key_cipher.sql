-- 0229_schema_pi_tool_key_cipher.sql
--
-- ADR-0102：Pi 工具密钥管理——照 ADR-0082（provider 密钥加密存 D1）把模式搬到工具管理。
-- `pi_tool_registry` 每行增两列：`api_key_cipher`（AES-GCM 密文 JSON）与
-- `api_key_hint`（末四位提示，形如 `…abcd`）。明文不落库、不进日志、不进响应。
--
-- ## 为什么两列都要加
-- `api_key_cipher` 存 `encryptSecret` 产出的三段 JSON（`ciphertext`/`iv`/`version`），
-- 由装配门控点查后解密，判断工具是否具备可用 key；KEK 复用 `UPLOAD_SIGNING_KEY`
-- （`requiredSecrets()` 常驻，不新增环境变量）。`api_key_hint` 供 `/admin/pi/tools`
-- 列表回显末四位，避免把密文或明文送进前端。两列与 `pi_ai_provider` 的同名列同形。
--
-- ## 旧行
-- SQLite 的 ADD COLUMN 不带 NOT NULL / DEFAULT，存量行（如 `noteGet` /
-- `catalogSearchBooks`）两列均为 NULL。读路径把 NULL 当「未配置 key」，装配期
-- 只影响声明在 `PI_TOOL_CONFIG_REQUIREMENTS` 里带 `key` 的工具（当前无工具声明 key，本列是
-- 纯预留）；现有工具无 key 需求，行为不变。本迁移不动其它列、不动任何数据行。
--
-- ## 执行顺序
-- 两条独立 ALTER TABLE ADD COLUMN，无索引/触发器依赖这两列，顺序不影响结果。
--
-- ## rollback:
--   ALTER TABLE pi_tool_registry DROP COLUMN api_key_cipher;
--   ALTER TABLE pi_tool_registry DROP COLUMN api_key_hint;
--   回滚只删列，密文不可恢复（加密存储不可逆，同 ADR-0080 物理删口径）。

ALTER TABLE pi_tool_registry ADD COLUMN api_key_cipher TEXT;
ALTER TABLE pi_tool_registry ADD COLUMN api_key_hint TEXT;
