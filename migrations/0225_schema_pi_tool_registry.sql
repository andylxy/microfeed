-- 0225_schema_pi_tool_registry.sql
--
-- Pi 工具全局启停（用户 2026-11-26 拍板「先做工具」）：建配置表存每个对话工具的启停位。
--
-- 背景：`installPiTools`（registry.ts）原本无条件装配全量 21 个对话工具，全局层面没有
-- 启停位——工具只要在代码里就一定注册，agent 预设勾不勾只决定该预设用不用。本表补上
-- 缺的全局层：装配前按 enabled 位过滤，禁用的工具不进 registry，全站所有 agent（含默认
-- 助手）都见不到。
--
-- **只建表、不插初始值**（照 0223 底座人设同款范式）：库无行时代码回落「全部启用」，
-- 存量站点升级后行为不变；管理员第一次切换某工具时才 UPSERT 写入该行。
--
-- name 对齐 `PI_TOOL_NAMES`（对话 21 工具名的单一真源）。description **不存库**——展示时
-- 从工具 builder 现算（builder 定义期只闭包捕获 db、不触库），保持「描述跟代码走」的
-- SSOT，库里只存启停位这一个真源。
--
-- 执行器 5 工具（PI_EXECUTOR_TOOL_NAMES）不纳入本表：执行器是无人监督跑的 cron 最小
-- 权限路径（ADR-0091），有自己的白名单语义，混进来会动到 writeTaskComplete 这类关键
-- 工具，风险不成比例（方案分叉②拍板：只管对话 21 个）。
--
-- type = schema。
-- rollback:
--   DROP TABLE IF EXISTS pi_tool_registry;

CREATE TABLE pi_tool_registry (
  name TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
