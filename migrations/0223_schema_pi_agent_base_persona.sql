-- ADR-0100：Pi 共享底座人设从代码常量改为可在线维护的配置行。
--
-- 背景：SYSTEM_PROMPT 硬编码在 `src/server/pi/tools/registry.ts`，上线后每次调整
-- 都要重新部署。本迁移建单行配置表，管理员在后台「共享底座人设」卡片改文本后立即生效。
--
-- 本迁移只建表、不插初始值：库无行时代码回落 `SYSTEM_PROMPT` 常量（registry.ts），
-- 存量站点升级后底座内容不变；管理员第一次保存时才 UPSERT 写入库。

CREATE TABLE pi_agent_base_persona (
  id TEXT PRIMARY KEY,
  instructions TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
