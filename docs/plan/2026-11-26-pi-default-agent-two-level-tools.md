## 功能：默认助手纳入两级工具管理（取消 tool_scope 例外）

- **状态**：已完成
- **日期**：2026-11-26

### 落点

- 层级：`src/server/pi/agent-preset-store.ts`（读侧）+ `migrations/0228_*`（数据）+ `tests/unit/pi-agent-preset.test.ts`（测试）+ `docs/novel-cms/adr/0101-*`（决策）
- 分层约束：改动只落在 server store 的读分支与数据迁移，不碰 `src/client` / React 组件；分层铁律见 AGENTS.md §3。前端 `PiAgentsTab` 已按 `preset.toolNames` 渲染勾选，无需改动。
- 是否新增模块：否

### 查重与扩展点

- 既有实现：`agent-preset-store.ts:187-192` 的 `toPreset()` 是唯一的 `tool_scope='all'` 读分支；全仓 `tool_scope` 引用已 grep 确认 21 处（ADR / plan / 迁移 / 测试 / store）。写入侧 `createAgentPreset` / `updateAgentPreset` 写的 `'custom'` 本就符合新语义，不改。
- 对应扩展点：加 D1 数据迁移；不需要加页面 / 权限码 / 端点。
- ADR-0099 D2 已写 ADR-0101 推翻并引用。

### 影响面

- `src/server/pi/agent-preset-store.ts`：`toPreset()` 删 `all` 分支（6 行 → 1 行）。
- `migrations/0228_data_pi_default_agent_two_level.sql`：一条 UPDATE，把存量 `all` 默认行填成 21 工具名快照并转 `custom`。
- `tests/unit/pi-agent-preset.test.ts`：改 2 个用例语义（「只改名字不冻结清单」「显式提交转 custom」），新增默认行空勾选 = 零工具的用例。
- `docs/novel-cms/adr/0101-pi-default-agent-two-level-tools.md`（新）、`docs/plan/featureList.md`（加行）。
- API 规范：无端点 / Schema 改动。
- D1 查询：迁移一条 UPDATE 按 `default_key` 走全量唯一索引（`pi_agent_preset_default_key` 只在 `default_key` 上，WHERE 带 `default_key = 'default'` 可命中），扫描 1 行；不涉及远程 D1。

### 上游隔离

- 新逻辑放新迁移文件；`agent-preset-store.ts` 是本项目自己的文件，只做行级删分支。
- 架构决策：ADR-0101（Accepted），推翻 ADR-0099 D2。

### 关键决策：存量默认行不能留空

0222 插入的默认行是 `tool_names='[]'`、`tool_scope='all'`。只删读分支不迁数据的后果是升级后默认助手零工具（所有新会话第一次对话没有工具）。因此迁移 0228 必须同时把该行 `tool_names` 填成 21 名快照、`tool_scope` 转 `custom`。只改仍是 `all` 的行，已显式改过的行不动。

### 验证

- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行为凑证据运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- 自验用只读探针（`node:sqlite` 内存库应用迁移两遍，断言行数 / 值 / 幂等），把数字写进本 plan。
- [x] 写出对应测试（不运行）
- [x] 只读探针数字已记录：0228 在 `node:sqlite` 内存库对三种行形态（种子 `all` / 已改过 `custom` / 非默认行）跑两遍，结果 ①种子行转 `custom` 且 `tool_names` 含 21 名；②另两行原样不动；③两遍输出逐字相同（幂等 PASS）。迁移内 21 名与 `PI_TOOL_NAMES` 逐字一致（21/21 PASS）。`check-migrations` 224 文件 0108→0228 连续、`check-adr` 101 册均 PASS。

### 完成记录

- 实际改动文件（6 个）：新增 `docs/novel-cms/adr/0101-pi-default-agent-two-level-tools.md`、`docs/plan/2026-11-26-pi-default-agent-two-level-tools.md`、`migrations/0228_data_pi_default_agent_two_level.sql`；修改 `src/server/pi/agent-preset-store.ts`、`tests/unit/pi-agent-preset.test.ts`、`docs/plan/featureList.md`。前端 `PiAgentsTab` 零改动（已按 `preset.toolNames` 渲染）。
- 证据：
  - 只读探针：0228 在 `node:sqlite` 内存库对三种行形态跑两遍，种子 `all` 行转 `custom` + 21 名、已改过 `custom` 行与非默认行不动、两遍结果逐字相同（幂等 PASS）；迁移内 21 名与 `PI_TOOL_NAMES` 逐字一致（21/21）。
  - 本地真库：先备份（38MB）→ `wrangler d1 migrations apply --local --persist-to <实例> --config <实例>` 应用 0228（2 commands ✅）→ CLI 验证 migCount=227 / maxName=0228 / 默认行 `custom` + `json_array_length=21`（已改过的运营数据未误伤）→ 删备份回到单库状态。
  - 门禁（用户手动触发）：6 项全 PASS（ADR 101 / 迁移 224 连续 0108–0228 / 布局 32 / 端点 30 / D1 508 语句 0 发现 / SSR 86 文件 0 违规）。
  - 类型与测试：`typecheck` 1173 文件 0 errors / 0 warnings / 11 hints；`i18n:check` 3479/3479；`vitest run tests/unit/pi-agent-preset.test.ts` 37/37 PASS。
- 结果：默认助手与普通预设走完全相同的第二级勾选路径，两级工具管理模型对全部 agent 一致；存量站点升级前后行为等价（都是全量 21）。
- 遗留：`tool_scope` 列保留为恒定 `'custom'` 的死列，消除需表重建（1 表复制 + 3 索引重建），留待以后有更强理由时单独做。远程 D1 待 deploy 自动应用 0228。
