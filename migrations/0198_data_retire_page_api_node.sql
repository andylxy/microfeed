-- 0198_data_retire_page_api_node.sql
--
-- ADR-0075 下线 /api/v1/* 契约与后台 api / api/auth / api/settings 三页后，
-- 0127 播种的 page_api 节点仍带 path='api'、entry_code='system:api:manage'
-- （0133 从 ext_menu 回填）。页面文件已删，admin-page-guards 重放迁移后会
-- 去读 src/pages/[adminPath]/api/index.astro 并报 ENOENT。
--
-- page_api 下仍挂着 app:mobile:access 与 system:api:manage 两枚 code 叶，
-- 且 api/explorer/index.astro 仍以 system:api:manage 守卫（ADR-0076 保留的
-- 空壳），故保留节点，只把 path 从已删的 'api' 改指向 'api/explorer'，
-- 并置 is_visible = 0 让它不进侧栏。entry_code 保持不变，页面守卫与授权树
-- 仍是同一把锁；隐藏页写法在这里不可用，0133 的触发器要求 entry_code
-- 非空时必须带 path。
--
-- type = data。
-- rollback: UPDATE ext_permission_nodes SET path = 'api', is_visible = 1 WHERE code = 'page_api';

UPDATE ext_permission_nodes
SET path = 'api/explorer',
    entry_code = 'system:api:manage',
    is_visible = 0
WHERE code = 'page_api';
