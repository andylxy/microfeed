# 功能：Pi 助手拆分为大模块入口 + 9 个独立页面（菜单 + 权限）

- **状态**：✅ 已完成（2026-11-18 执行完成，见「完成记录」；测试由用户手动触发 `.microfeed-gate-subset` 验收）
- **日期**：2026-11-18
- **决策（用户拍板）**：B（9 页独立权限码，共 18 条）+ ①（嵌套 `group_pi` 分组）+ 删除旧 `/pi` 路由 + 保留运营字段（迁移只改 code/kind/path/entry_code，不动 name_zh/name_en/icon/is_visible/sort）
- **上游 ADR**：ADR-0078（本方案先落 plan，ADR 随执行落盘；编号 0078 已核准未被占，`docs/novel-cms/adr/` 最大 0077）

## 落点

- 层级：`migrations` + `src/shared`（Constants / AdminPageGuards / i18n）+ `src/pages/[adminPath]/pi/*` + `src/pages/[adminPath]/ajax/pi/**` + `src/components/admin/pi/*` + `src/server/rbac/seed.ts` + `src/shared/RbacPermissionDocs.ts`
- 分层约束：页面守卫在 `.astro`（server 侧 `requirePagePermission`），权限码真源在 `src/shared/Constants.ts`，节点种子在 `src/server/rbac/seed.ts` + migration —— 三镜像必须同批改，符合 AGENTS.md §3（shared 中立、server 不 import client）。
- 是否新增模块：否（拆分既有 Pi 模块，不新建表/DO/端点，只重排权限边界与路由）

## 查重与扩展点

- 既有实现：单页 `src/pages/[adminPath]/pi/index.astro` 挂 `PiApp`，内部 9 tab（`PiApp.tsx:40-112`）；权限节点 1 page（`0203_seed_pi.sql:58`）+ 2 code 叶子（`:59-60`）；权限码 `content:pi:read/manage`（`Constants.ts:340-341`）。
- 对应扩展点：加后台页面（9 个）+ 加权限码（18 条）+ 加 D1 迁移（0206）+ 改菜单（嵌套分组）。
- **加页面必做 `AdminPageGuards.ts` 登记**（9 条）；加页面 ≠ 加权限码（本次两者都做）。

## 已核准的硬约束（量化，执行时不可违反）

1. **触发器**：`0133:54-68` 两个触发器 `trg_permission_nodes_entry_needs_path_{ins,upd}` 强制「entry_code 非空 ⇒ path 非空」，且 upd 触发器是 `BEFORE UPDATE OF entry_code, path`。→ 把 `page_pi` 降级为分组时**必须同一句 UPDATE 同时清 `path` 与 `entry_code`**，否则迁移 ABORT。
2. **菜单码不变量**：`tests/worker/admin-menu.test.ts:97-100` 要求每个 `ADMIN_MENU_CODES` 成员存在 `page_<code>` 节点。→ **必须退役 `ADMIN_MENU_CODES.PI`**（否则 `page_pi` 改分组后报 `no page node for pi`），改设 9 子码 `PI_CHAT='pi_chat'`…`PI_USAGE='pi_usage'`。
3. **分组不可带 `page_` 前缀**：`menuCodeFromNodeCode`（`AdminSidebarItems.ts:38-40`）只看前缀不看 kind。分组若叫 `page_pi` 会得 `id='pi'` 产生伪高亮。→ 分组 `code='group_pi'`、`id='group_pi'`、不参与 active 判定，靠 `hasActiveDescendant`（`AdminMenuItemLink.tsx:113`）反哺展开。
4. **子页高亮**：每个子页 `.astro` 必须传**自己的** `activeNavItem`（`PI_CHAT`…），否则 9 子页全不亮 + 父组不展开。
5. **子页 i18n key 推导**：`admin-menu.test.ts:398-411` 按 `code.replace(/^page_/)` 推导 `menu.item.<navCode>`。→ `page_pi_chat`→`menu.item.pi_chat`。**不可复用 `pi.ui.tabX`**，必须新建 9 组 `menu.item.pi_*`。
6. **code 叶子挂 page 下**：ADR-0038 明文 + 现有三例（`0183:77-85` yao-alia、`0184:126-134` fang-yao、`0203:59-60` pi）都 `parent_code='page_<module>'`。→ 18 个新 code 叶子各挂自己 `page_pi_<x>`，`code = permission_code = 'content:pi-<x>:<read|manage>'`。

## 9 子页 ↔ 权限码 ↔ 路由 ↔ 端点 映射（B 方案核心）

| 子页路由 | 菜单码 | 页面节点 code | read 码 | manage 码 | 对应 ajax 前缀 | 端点数(read/manage) |
|---|---|---|---|---|---|---|
| `pi/chat` | `pi_chat` | `page_pi_chat` | `content:pi-chat:read` | `content:pi-chat:manage` | `/pi`、`/pi/[sid]`及子路径 | 10 (3/7) |
| `pi/memory` | `pi_memory` | `page_pi_memory` | `content:pi-memory:read` | `content:pi-memory:manage` | `/pi/facts*` | 9 (4/5) |
| `pi/notes` | `pi_notes` | `page_pi_notes` | `content:pi-notes:read` | `content:pi-notes:manage` | `/pi/notes*` | 7 (3/4) |
| `pi/tasks` | `pi_tasks` | `page_pi_tasks` | `content:pi-tasks:read` | `content:pi-tasks:manage` | `/pi/tasks*` | 6 (2/4) |
| `pi/rules` | `pi_rules` | `page_pi_rules` | `content:pi-rules:read` | `content:pi-rules:manage` | `/pi/rules*` | 7 (3/4) |
| `pi/audit` | `pi_audit` | `page_pi_audit` | `content:pi-audit:read` | `content:pi-audit:manage` | `/pi/audit*` | 2 (1/1) |
| `pi/pending` | `pi_pending` | `page_pi_pending` | `content:pi-pending:read` | `content:pi-pending:manage` | `/pi/actions*` | 3 (1/2) |
| `pi/providers` | `pi_providers` | `page_pi_providers` | `content:pi-providers:read` | `content:pi-providers:manage` | `/pi/providers*` | 5 (1/4) |
| `pi/usage` | `pi_usage` | `page_pi_usage` | `content:pi-usage:read` | `content:pi-usage:manage` | `/pi/usage` | 1 (1/0) |

- 端点总数 **50**（read 19 全 GET / manage 31 全 POST·PUT·DELETE），分布见探查（`src/pages/[adminPath]/ajax/pi/**` 各文件 `requireRbac` 行）。
- 注意命名映射：**memory 功能 ↔ `facts` 路由**、**pending 功能 ↔ `actions` 路由**（路由前缀与功能名不同）。

## 影响面（量化清单）

### 1. migration `0206_data_split_pi_module.sql`（新建，type=data，带 rollback）
- UPDATE `page_pi` → `code='group_pi'`、`kind='group'`、同句清 `path`/`entry_code`；**保留** name_zh/name_en/icon/i18n_key/is_visible/sort（决策：保留运营字段）。`parent_code` 仍 `group_content`、`sort` 仍 118。
- 其下 2 个旧 code 叶子 `pn_content_pi_read`/`pn_content_pi_manage`：DELETE（随旧码退役，见下）。
- INSERT 1 个分组已由 UPDATE 承担，另 INSERT 9 个 page 节点（`page_pi_chat`…`page_pi_usage`，parent=`group_pi`，sort 1–9，path=`pi/<x>`，entry_code=`content:pi-<x>:read`，icon 取 `MENU_ICON_NAMES` 已注册名，i18n_key=`menu.item.pi_<x>`）。
- INSERT 18 个 code 叶子（各挂 `page_pi_<x>`）。
- DELETE `ext_permissions` 中 `content:pi:read`/`content:pi:manage` 两行（旧码退役）。

### 2. `src/shared/Constants.ts`
- `PERMISSION_CODES`：+18（`CONTENT_PI_CHAT_READ`…`CONTENT_PI_USAGE_MANAGE`）、−2（`CONTENT_PI_READ`/`CONTENT_PI_MANAGE`）。
- `ADMIN_MENU_CODES`：−1（`PI`）、+9（`PI_CHAT`…`PI_USAGE`）。

### 3. `src/server/rbac/seed.ts`
- `RBAC_PERMISSIONS`（标记区内）：+18、−2（`rbac:gen` 重铺）。

### 4. `src/shared/RbacPermissionDocs.ts`
- −2 旧条目（`:582`/`:591`）、+18 新条目（summary/gates/caveats）。

### 5. `src/shared/AdminPageGuards.ts`
- −1（`pi`）、+9（`pi/chat`…`pi/usage` → 各自 read 码）。

### 6. `src/shared/AdminSidebarItems.ts`
- 无逻辑改动（`buildSidebarItems` 已支持嵌套分组）。确认无需改。

### 7. 端点权限重绑：`src/pages/[adminPath]/ajax/pi/**` 共 **32 个路由文件 / 50 个 requireRbac 调用**
- 每个 GET `content:pi:read` → 所属功能 `content:pi-<x>:read`；每个写 `content:pi:manage` → `content:pi-<x>:manage`。

### 8. 页面 + 组件
- 删 `src/pages/[adminPath]/pi/index.astro`、`src/components/admin/pi/PiApp.tsx`。
- 新建 9 个 `src/pages/[adminPath]/pi/<x>/index.astro`（各 `requirePagePermission(对应 read 码)` + `activeNavItem=PI_<X>` + `AdminShell`）。
- 新建 `src/components/admin/pi/PiChatApp.tsx`（下沉 PiApp 的 sessions/currentId/loadSessions，包 `PiChatTab`）；其余 8 Tab 组件原样复用（均 0 props，已核准）。

### 9. i18n `src/shared/i18n/{en,zh-CN}.ts`
- +9 组 `menu.item.pi_*`（en+zh = 18 条，节点名）。
- +9 组 `pageTitle.pi<X>` / `pageDocumentTitle.pi<X>`（驼峰，与既有 `pageTitle.loginLogs` 惯例一致；en+zh = 36 条）。
- 清理 PiApp 专属孤儿 tab 键：`pi.ui.tabMemory/tabNotes/tabTasks/tabRules/tabAudit/tabPending/tabUsage`（PiApp 删除后 0 引用）；**保留** `pi.ui.tabChat`（`PiChatTab.tsx:372,389` 仍用）、`pi.ui.tabProviders`（`PiProviderTab.tsx:177` 仍用）。执行时以 grep 复核为准。

### 10. 测试（只写不跑）
- `tests/worker/admin-menu.test.ts`：`:305-350` 顺序数组把 `ADMIN_MENU_CODES.PI` 换成 9 子码（列在 `group_pi` 下）；`group_pi` 会经 `groupCodes` 校验为 group 节点（`:102-106`）。
- `tests/unit/admin-page-guards.test.ts`：`:435-442` 分组集合 6→7（加 `group_pi`）；9 个新 path 需文件+目录项齐备。
- 新增/调整 endpoint-guard 相关断言（旧码移除后不得再引用）。

## 上游隔离

- 不涉上游表；权限节点/码均为 ADR-0077 引入的 Pi 专属，拆分不碰上游文件。
- 架构决策：ADR-0078（执行时落盘，本 plan 先行）。

## 验证

- 测试只写不跑；门禁由用户手动触发 `.microfeed-gate-subset`。不自行为凑证据跑 `yarn test`/`typecheck`/`check`。
- 自验只读探针：迁移后 `SELECT code,kind,parent_code,path,entry_code FROM ext_permission_nodes WHERE code LIKE 'page_pi%' OR code LIKE 'group_pi'`（应 1 group + 9 page）；`SELECT count(*) FROM ext_permission_nodes WHERE kind='code' AND code LIKE 'content:pi-%'`（应 18）；旧码 `SELECT count(*) FROM ext_permissions WHERE code IN ('content:pi:read','content:pi:manage')`（应 0）。
- [x] 写出对应测试（不运行）
- [x] 只读探针数字已记录（见「完成记录·证据·复核」：50 端点 read19/manage31、残留 0、apply/rollback 实测）

## 旧码退役的安全性（已核准）

- `content:pi:read`/`content:pi:manage` **未默认授予任何角色**（`seed.ts:93-94` 只在 RBAC_PERMISSIONS 目录，不在 `EDITOR_PERMISSIONS`；两角色 `permissions:[...EDITOR_PERMISSIONS]`，super_admin 走 `*` 通配）。
- 除 50 个 Pi 端点 + 旧页面守卫（`pi/index.astro:16`、`AdminPageGuards.ts:74`，均随拆分改掉）外，**无非 Pi 引用**。
- → 退役后 super_admin 经 `*` 仍全通；无 `ext_role_permissions` 授权关系需清理。**但**若生产库曾通过 UI 给非 super_admin 角色手工授过旧码，删除后这些角色会失 Pi 访问，需重授新码——执行前建议对现库跑一次只读探针确认。

## 完成记录（做完后补，必须绑真实证据）

- 实际改动文件（46 tracked 改 + 13 新增）：
  - 改：`src/shared/Constants.ts`、`src/server/rbac/seed.ts`、`src/shared/RbacPermissionDocs.ts`、`src/shared/AdminPageGuards.ts`、`src/shared/i18n/{en,zh-CN}.ts`、`src/components/admin/pi/PiChatTab.tsx`、`ajax/pi/**` 32 个路由文件、`tests/worker/admin-menu.test.ts`、`tests/worker/permission-tree-endpoints.test.ts`、`tests/unit/admin-page-guards.test.ts`、`tests/unit/pi-i18n-keys.test.ts`、`docs/plan/featureList.md`、`docs/plan/2026-11-18-pi-module-split.md`
  - 新增：`docs/novel-cms/adr/0078-pi-module-split.md`、`migrations/0206_data_split_pi_module.sql`、`src/components/admin/pi/PiChatApp.tsx`、`src/pages/[adminPath]/pi/{chat,memory,notes,tasks,rules,audit,pending,providers,usage}/index.astro`（9 个）
  - 删：`src/pages/[adminPath]/pi/index.astro`、`src/components/admin/pi/PiApp.tsx`
- 证据：
  - `git diff --stat`：46 files changed, 296 insertions(+), 245 deletions(−)，另有 13 个新增文件（未 commit，工作区态）。
  - `yarn rbac:check` 真实输出：`rbac:check 通过：78 个码，seed、迁移、说明都齐。`（生成器校验，非门禁测试）。
  - **复核（续会话后补，只读探针 + 临时副本 apply/rollback）**：
    - 50 个 `requireRbac` 调用全部换新码、0 旧码引用（`grep -rn 'content:pi:read|manage' ajax/pi/` = 0）；换码忠实：每个旧 `CONTENT_PI_READ`→新 `_READ`、旧 `CONTENT_PI_MANAGE`→新 `_MANAGE`，无一次 read/manage 颠倒（`git diff` 逐行核对）。
    - 端点 read/manage 实测分布（`node` 统计）：chat 3/7、memory 4/5、notes 3/4、tasks 2/4、rules 3/4、audit 1/1、pending 1/2、providers 1/4、usage 1/0，合计 **read 19 / manage 31 = 50**（与 plan 总账一致；本表三行 read/manage 已按实测修正）。
    - 三镜像一致：`Constants.ts` 18 码 + 9 菜单码（`PI_CHAT`…`PI_USAGE`）、`seed.ts:93-110` 18 码、`AdminPageGuards.ts:74-82` 9 条守卫、`RbacPermissionDocs.ts` 18 条；`rbac:check` 78 码通过。
    - 9 个 `pi/<x>/index.astro` 各带自己的 `requirePagePermission(对应 read 码)` + `activeNavItem=PI_<X>`（实测 guard=1 / activeNav=2 各 9 页）。
    - i18n：`menu.item.pi_*` 9 组（en/zh）+ `pageTitle.pi*`/`pageDocumentTitle.pi*` 9 组（en/zh）；孤儿 `pi.ui.tabMemory/Notes/Tasks/Rules/Audit/Pending/Usage` 已清，`tabChat`/`tabProviders` 保留且仍被 `PiChatTab`/`PiProviderTab` 引用（grep 验证）。
    - **迁移 apply/rollback 实测**（在本地 D1 库 `.microfeed/instances/ctwh-881019-xyz/.../miniflare-D1DatabaseObject/*.sqlite` 的临时副本上跑，真库未动）：apply 成功（0133 触发器未 ABORT，因降级同句清 path+entry_code），post 形状 = group_pi 1 / page_pi_* 9 / content:pi-* code 18 / 旧 code 0 / 旧 ext_permissions 0 / 新 ext_permissions 18；group_pi 保留 name_zh「Pi 助手」/icon「bot」/sort 118/parent group_content（决策 D4 运营字段未动）。rollback（注释段去 `--` 前缀执行）恢复：page_pi=1（kind=page、path=pi、entry_code=content:pi:read、sort=118）、旧 code 2、旧 ext_permissions 2、新行全清 0。
  - **code-review 双轴循环（Standards + Spec 并行）修复 5 项**：
    1. **MIG-003 硬红**：文件名第二段 `split` 不在允许类型表 → 改名 `0206_split_pi_module.sql` → `0206_data_split_pi_module.sql`；`npx tsx scripts/check-migrations.ts` 由 `MIG-003 type "split" is not in [...]` 转为 `OK: 202 migration files`。
    2. **幂等**：两处 `INSERT INTO ext_permission_nodes` → `INSERT OR IGNORE`（README §4 要求数据迁移可重放）；副本上连续 apply 两次均成功、无 PK ABORT，形状仍 group1/page9/code18。
    3. **rollback 孤儿节点**：原 rollback 先 INSERT 旧码叶（parent=`group_pi`）后 UPDATE 改名，回滚后 parent_rows=0（孤儿）。改为「先 UPDATE group_pi→page_pi，再 INSERT 旧码叶（parent=`page_pi`），最后删新行」；实测回滚后旧码叶 parent_rows=1、无孤儿。
    4. **权限说明与端点不符**：`RbacPermissionDocs.ts` chat:read 原写「模型读取」，但 `ajax/pi/[sessionId]/model.ts` 是 POST→manage、无模型读端点 → `gates` 改「会话列表 / 会话详情 / 会话 state」、`summary` 同步补「会话详情」（对应 index GET / [sessionId] GET / state GET 三个真实读端点，条目内不再自相矛盾）。
    5. **测试不变量缺失**：`permission-tree-endpoints.test.ts` 原只断言总行数 112（新旧增减可抵消）→ 增显式断言：旧 `content:pi:read|manage` 与 `page_pi` 必须为 false、`group_pi` 为 true、9 页 + 18 码逐个必须存在。
  - 另：plan §9 的 i18n 键名 `pageTitle.pi_*` 实为驼峰 `pageTitle.pi<X>`（与 `loginLogs` 惯例一致），已修正文档措辞。
  - 未采纳的 judgement call（附理由）：9 个子页壳同构属仓库既有惯例（`yao-alia` 亦然）；`content:pi-usage:manage` 无端点系 D1 决策「9 页各 2 码共 18 条」使然，删码会违反 spec；`只授 super_admin（走通配 *）。` 重复 22 次是文件既有风格（含非 Pi 段），不在本次 diff 引入；「落地」一词在 15+ 份 docs（含 ADR/project-notes）通用，且禁用规则针对代码注释而非文档。
- 结果：9 子页独立权限码落地（18 码，`content:pi-<x>:read|manage`）、`group_pi` 嵌套分组、9 个 `pi/<x>` 子页 + `PiChatApp`、旧单页 `/pi` + `PiApp` 删除、旧 `content:pi:read|manage` 退役（未默认授角色，super_admin 走 `*`）。
- 遗留：
  1. 测试未跑：`admin-menu` / `admin-page-guards` / `permission-tree-endpoints` / `pi-i18n-keys` 已按新结构改，但按约定只写不跑，待用户手动触发 `.microfeed-gate-subset` 验收。
  2. ~~旧码退役残留风险~~：本地实例 `ctwh-881019-xyz` 实测 `ext_role_permissions JOIN ext_permissions ON permission_id=id WHERE code IN ('content:pi:read','content:pi:manage')` = **0**（无任何角色授过旧码）。生产库若曾手工授过仍需重授新码，但本地无残留。
  3. 迁移未 apply：`0206_data_split_pi_module.sql` 未在真库执行（迁移由用户手动 `yarn manage --local` 或门禁应用）。已在临时副本上验证 apply/rollback 均正确，真库 apply 后形状应与「证据」节实测一致（group 1 / page 9 / code 18）。
