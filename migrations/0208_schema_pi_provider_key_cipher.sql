-- 0208_schema_pi_provider_key_cipher.sql
--
-- ADR-0082：Pi 第三方 provider 的密钥从 Workers Secret 改为加密存 D1。
-- 每行 `pi_ai_provider` 增两列：`api_key_cipher`（AES-GCM 密文 JSON）与
-- `api_key_hint`（末四位提示，形如 `…abcd`）。明文不落库、不进日志、不进响应。
--
-- ## 为什么两列都要加
-- `api_key_cipher` 存 `encryptSecret` 产出的三段 JSON（`ciphertext` / `iv` /
-- `version`），由 CredentialStore 按行 id 点查后解密，经 SDK 的 credential
-- 注入发给上游——不再读 `env[api_key_ref]`。`api_key_hint` 供列表/编辑页回显
-- 末四位，避免把密文或明文送进前端。两者与 `ext_cloud_usage_token` 同形
-- （token_cipher / token_hint），复用 `UPLOAD_SIGNING_KEY` 作 KEK。
--
-- ## 旧行
-- SQLite 的 ADD COLUMN 不带 NOT NULL / DEFAULT，存量行的两列均为 NULL。
-- 读路径把 NULL 当「未配置 key」：装配期 `providerDefect` 判
-- `key_cipher_missing`，该行走不到请求、下拉不列出，UI 提示重填 key——
-- fail-closed，不静默降级。旧的 `api_key_ref` 列保留不删（兼容字段，
-- 新逻辑不依赖它），故本迁移不动其它列、不动任何数据行。
--
-- ## 执行顺序
-- 两条独立 ALTER TABLE ADD COLUMN，无索引/触发器依赖这两列，顺序不影响结果。
--
-- ## rollback:
--   ALTER TABLE pi_ai_provider DROP COLUMN api_key_cipher;
--   ALTER TABLE pi_ai_provider DROP COLUMN api_key_hint;
--   回滚只删列，密文不可恢复（加密存储不可逆，同 ADR-0080 物理删口径）。

ALTER TABLE pi_ai_provider ADD COLUMN api_key_cipher TEXT;
ALTER TABLE pi_ai_provider ADD COLUMN api_key_hint TEXT;
