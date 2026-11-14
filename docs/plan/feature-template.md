# 功能立项规划模板

> 归属：`docs/plan/` — 专门放计划与设计文档。新功能立项时复制本模板填写。
> 成品命名：`docs/plan/YYYY-MM-DD-<功能名>.md`（`YYYY-MM-DD` 用当天日期；同一天多条用描述区分）。
> 联动：建好后把链接回填进 `featureList.md` 那一行的「关联 Plan」列；实现后回写该行状态为 ✅ 已完成 → 闭环。
> 配套：查重与扩展步骤见 `docs/zh/09-new-module.md` §0，扩展点速查见根 `AGENTS.md` §5，分层铁律见 §3。
> 所有功能记录 + `docs/bugs/bugsList.md` 的 Bug 记录，合起来是按时间排序的**项目进程日志**。

```markdown
## 功能：<名称>

- **状态**：规划中 / 进行中 / 已完成（改状态即更新进度）
- **日期**：YYYY-MM-DD

### 落点
- 层级：<src/server / src/pages + src/components / src/shared / src/client / packages / manage-cli / themes / migrations>
- 分层约束：<对照 AGENTS.md §3 三条铁律说明为何落在此层>
- 是否新增模块：是/否（是 → 走 09 册 §0 查重后的新建流程）

### 查重与扩展点
- 既有实现：<查重结果，给文件路径或行号；禁造轮子>
- 对应扩展点：<加后台页面 / 加权限码 / 加 API 端点 / 加 D1 迁移 / 加主题 / 加 CLI 命令>
- 加页面必做 `AdminPageGuards.ts` 登记；加页面 ≠ 加权限码

### 影响面
- <列出会动到的文件与被牵连的调用方>
- API 规范真源见 `AGENTS.md` §3（Zod Schema 在 `src/shared/ApiSchemas.ts`）；生成产物绝不手改
- D1 查询：<`EXPLAIN QUERY PLAN` 结果、预计扫描行数与读取字节数；远程 D1 每日 5M 行读 / 100K 行写>

### 上游隔离
- 新逻辑放 `ext_*` 表 / 新文件；上游文件只插行级改动
- 架构决策：<先写 `docs/novel-cms/adr/ADR-NNNN-*.md` 再引用；无则写「无」>

### 验证
- 测试只写不跑；门禁只由用户手动触发 `.microfeed-gate-subset`，不自行为凑证据运行 `yarn test` / `typecheck` / `check` / 构建 / dev server。
- 自验用只读探针（`EXPLAIN QUERY PLAN`、行数、字节数），把数字写进代码注释或本 plan。
- [ ] 写出对应测试（不运行）
- [ ] 只读探针数字已记录

### 完成记录（做完后补，必须绑真实证据）
- 实际改动文件：<与「影响面」对一下，偏差大说明规划没做到位；贴 `git diff --stat` 输出>
- 证据（至少其一，禁止只写「已完成」）：
  - 改动文件 diff：`git diff --stat` 输出，或逐文件改动摘要
  - 测试 / 构建：门禁或构建**真实输出**（须来自用户手动触发的门禁；普通任务不得为凑证据自行运行）
  - commit hash：<已提交则填，如 `a1b2c3d`，且 `git show --stat <hash>` 能对上改动>
- 结果：<一句话结论>
- 遗留：<未尽事项，没有写「无」>

> ⚠️ 状态标 ✅ 已完成前，上面「证据」必须有真实内容。没有证据 = 虚假报备，会被 `/process-log-audit` 抽查打回。
```
