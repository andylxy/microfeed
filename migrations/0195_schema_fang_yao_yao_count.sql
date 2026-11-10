-- 0195: `fang_yao` 补 `yao_count` 列（源 FangYao.YaoCount）。
--
-- 背景：App `GetBookIdFang` wire 的 `yaoCount` 字段 = 源 `YaoCount` 列
-- （netcore `AllFang`: `yaoCount = x.YaoCount`），它既不等于组成行数也不等于
-- `yao_list` 切分数（318 方实测仅 7 方巧合相等）。0184 导入时漏掉该列。
--
-- 本文件只加列；取值由 0196 从 `ctwh/FangYao.sql` 回填。schema 与 data 拆成两条，
-- 迁移分类器（MIG-003 的 `<type>` 词表）才能对 data 那半条要求可执行回滚。
--
-- rollback: ALTER TABLE fang_yao DROP COLUMN yao_count;（SQLite 3.35+ 支持删列；
-- 本列可由 dump 全量重建，删除不丢真源数据。）

ALTER TABLE fang_yao ADD COLUMN yao_count INTEGER;
