# ADR-0078: Pi 模块拆分为大模块入口 + 9 个独立权限页

ADR-0077 把 AI 助手五功能并入单一 Pi 模块，权限只设 2 码（`content:pi:read` / `content:pi:manage`），侧栏 1 个 page 节点挂 9 个 tab（`PiApp.tsx` 单组件）。运营使用后反馈：单页承载 9 tab 过重，且 2 码粒度太粗——能看对话的人同时能配 AI 提供商、能回滚审计，无法按功能分权。本决策把 Pi 拆为「大模块入口 + 9 个独立页面」，每页独立权限码（共 18 条），侧栏走嵌套分组。

- 状态：Accepted（2026-11-18 拍板，四项决策经数据完整性量化核准；基线按仓库实测校准）
- 关联：ADR-0077（独立 Pi 模块，被本决策细化其权限边界）、ADR-0069（分类看板退役，分组节点范式）、ADR-0038（code 叶子挂 page 下）
- 依据：`docs/plan/2026-11-18-pi-module-split.md`（拆分 plan，含 13 项数据完整性核准）

## 决策

1. **D1 九页独立权限码**：9 个子页各设 `:read` / `:manage` 两码（`content:pi-<x>:read|manage`，`<x>` ∈ chat/memory/notes/tasks/rules/audit/pending/providers/usage），共 18 条。旧 `content:pi:read|manage` 退役（`ext_permissions` 删 2 行）。旧码未默认授予任何角色（`seed.ts` 只在目录、不在 `EDITOR_PERMISSIONS`；super_admin 走 `*` 通配），退役不影响既有授权。理由：2 码管 50 端点粒度太粗，按功能分权是运营硬需求。
2. **D2 嵌套分组**：旧 page 节点 `page_pi` 降级为分组 `group_pi`（`kind='group'`、同句清 `path`+`entry_code` 绕 0133 触发器），9 个 page 节点挂其下（`parent_code='group_pi'`，sort 1–9，path=`pi/<x>`）。`buildSidebarItems` 的 `pruneEmptyParents`/`linkGroups`/`toOutput` 均递归，嵌套分组零逻辑改动。理由：9 页平铺在 `group_content` 会让内容组爆炸，嵌套分组与「内容管理」等大模块形态一致。
3. **D3 删除旧 `/pi` 路由**：删 `pi/index.astro` + `PiApp.tsx`（9 tab 单页组件），新建 9 个 `pi/<x>/index.astro`。`PiChatApp` 下沉 PiApp 持有的 `sessions/currentId/loadSessions` 包 `PiChatTab`；其余 8 个 Tab 组件均 0 props，原样复用。理由：旧单页路由与 9 页新结构互斥，保留会双入口。
4. **D4 迁移保留运营字段**：`page_pi`→`group_pi` 降级只改 `code`/`kind`/`path`/`entry_code`，保留 `name_zh`/`name_en`/`icon`/`i18n_key`/`is_visible`/`sort`/`parent_code`（仍 `group_content`、sort 仍 118）。理由：这些是运营可见面，迁移不应擅改；分组名沿用「Pi 助手」。

## 考虑过的选项

- **9 页平铺 `group_content`**：不选。内容组已有 10+ 页，再加 9 页侧栏过长；嵌套分组更清晰（D2）。
- **保留 `ADMIN_MENU_CODES.PI` + 9 子页**：不选。`admin-menu.test.ts:97-100` 要求每个 `ADMIN_MENU_CODES` 成员存在 `page_<code>` 节点，`page_pi` 改分组后报 `no page node for pi`；必须退役 `PI` 改设 9 子码（D1）。
- **分组沿用 `page_pi` code**：不选。`menuCodeFromNodeCode` 只看 `page_` 前缀不看 kind，分组叫 `page_pi` 会得 `id='pi'` 产生伪高亮；分组须 `group_pi`（D2）。
- **复用 `pi.ui.tabX` 作子页 i18n**：不选。`admin-menu.test.ts:398-411` 按 `code.replace(/^page_/)` 推导 `menu.item.<navCode>`，`page_pi_chat`→`menu.item.pi_chat`，与 `pi.ui.tabChat` 不同命名空间；须新建 9 组 `menu.item.pi_*`。

## 后果

- **权限码三镜像 +18−2**：`Constants.ts PERMISSION_CODES` 61→77、`seed.ts RBAC_PERMISSIONS` 同步（`rbac:gen` 重铺）、`ext_permissions` 61→77 行；`RbacPermissionDocs.ts` −2 旧条目 +18 新条目。`admin-endpoint-guards.test.ts` 守三镜像相等。
- **菜单码 +9−1**：`ADMIN_MENU_CODES` −`PI` +`PI_CHAT`…`PI_USAGE`；`ADMIN_PAGE_GUARDS` −`pi` +9（`pi/chat`…`pi/usage`）。
- **节点行 +27−3**：`ext_permission_nodes` 删 2 旧 code 叶子、UPDATE 1（page→group）、INSERT 9 page + 18 code 叶子。0133 触发器强制「entry_code 非空 ⇒ path 非空」，降级须同句清两列。
- **端点重绑 50 处**：`ajax/pi/**` 32 文件 50 个 `requireRbac`，GET `content:pi:read`→所属功能 `:read`、写 `content:pi:manage`→`:manage`。
- **i18n +9 组 +清孤儿**：`menu.item.pi_*`（en+zh 18 条）、`pageTitle.pi_*`/`pageDocumentTitle.pi_*`（en+zh 36 条）；`pi.ui.tabX` 中 7 个成孤儿删除，`tabChat`/`tabProviders` 仍被 `PiChatTab`/`PiProviderTab` 引用保留。
- **旧码退役残留风险**：若生产库曾通过 UI 给非 super_admin 角色手工授过旧码，删除后这些角色失 Pi 访问需重授新码。执行前应对现库跑只读探针确认（`SELECT count(*) FROM ext_role_permissions WHERE permission_code IN ('content:pi:read','content:pi:manage')`，预期 0）。
- **未验证项**：迁移后节点树形状、9 子页守卫与高亮、50 端点重绑后 403 边界。本 ADR 给出数字来源，测试只写不跑，门禁由 `.microfeed-gate-subset` 触发。
