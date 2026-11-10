# ADR-0074: App 内容端点数据源切到独立模块表

移动端 8 个 `/api/AppBookRequest/*` 内容端点（GetNav / GetBookChapter / GetChapterContent / GetBookIdFang / GetAllZhongYao / GetAliaZhongYao / GetAllMingCi / GetTipsStyleConfig）此前查 `items`（按 `tcm_kind` 派生）+ `channels`（书行与会员门）+ `ext_category`（分类）。ADR-0058/0060/0061/0062/0065 落地后，`book_info` / `book_chapter(+body)` / `fang_yao(+body)` / `ming_ci` / `zhong_yao` / `yao_alia` 已是后台 CRUD 与前台 Web 站的真源，于是出现「后台改了新表、App 看不到」的分叉。本决策把 8 个读函数的数据源整体切到独立模块表，**wire 形状与字段值保持与 netcore 旧后端逐字节一致**（`GetTipsStyleConfig` 不切：它读的 `ext_annotation_markers` 不属这 5 个模块）。

- 状态：Accepted（2026-11-10 实施；golden 重放 7/7 接口 0 差异）
- 关联：ADR-0044（App 会员档）、ADR-0048（App 读缓存）、ADR-0058 / 0060 / 0061 / 0062 / 0065（独立模块）、ADR-0066（前台站点同源切换）
- 证据：`.tasks/2026-11-10-app-endpoint-data-source-switch-plan.md`（方案）、`.scratch/app-datasource-switch/issues/`（工单 t0–t8）、`.scratch/app-wire-diff/`（netcore 9991 真实抓包 + 比对结论）

## 决策

1. **8 个读函数只读新表**，函数签名与返回类型不变：分类 → `settings.book_groups` + `book_info`；目录 → `book_chapter`；正文 → `book_chapter_body`；方剂 → `fang_yao` + `fang_yao_body`；中药 → `zhong_yao` + 经疏书 body；别名 → `yao_alia` + `zhong_yao.zhong_yao_list` + `book_chapter_body.bie_ming`；名词 → `ming_ci`。
2. **JOIN 键是 `book_no`，不是 `book_info.id`**：`book_chapter.source_book_legacy_id` / `fang_yao.source_book_legacy_id` 存的是 netcore 数值书号（`1001000`）。
3. **会员门沿用 ADR-0044 语义，判据换成 `book_info.hot_book`**（0 公开 / 1 隐藏 / 2 会员）+ `deleted_at IS NULL`；公开档读会员书返回空。
4. **经疏合并去掉了 429 药名锚点，但保留一份顺序清单**：`GetAllZhongYao` 按 netcore `ZhongYaoService.HandleBookChapterBody` 原算法重放——172 味基线 + 经疏 body 按 `JINGSHU_BODY_ORDER` 遍历，「首建 / 同名合并」由处理顺序自然分流，601 味逐字节一致。两者性质不同：锚点名单是「哪些药名该出现」的快照（可由算法导出，故退役），顺序清单是「body 按什么序处理」——netcore 的 body 查询无 ORDER BY，返回源表主键序，这个序**无法从任何一列推导**（它既不等于 `receipt_no` 升序也不等于 `chapter_section` 序），只能固化。不变式：经疏书任何带 `bencao_yao_name` 的行必须出现在清单里，否则 `getAppAllYao` 抛错要求重新生成，不静默跳过。
5. **经疏行源按源书号 `book_no='400100'` 定位**，不用 `case_division='bencao'`（该分组还有「神农本草经・(人纪)」385 行有名 body），也不用 `receipt_no` 区间（那是源主键分配的巧合）；3 行 golden 漂移（丹砂 / 石钟乳 / 空青）在 SQL 里显式排除，与「清单漏行」区分开。
6. **字段级补齐走数据迁移，不在读路径兜底**：`fang_yao.yao_count`（0195 建列 / 0196 回填，源 `FangYao.YaoCount`，318 方实测不等同于组成行数或 `yao_list` 切分数）与 `book_info.case_tag`（0197，源 `WorkInfo.Case`，App 靠它决定方药页/单位页显隐；0175 播种时写空串导致全部落 0）。schema 与 data 分文件，迁移分类器才能对 data 那半条要求可执行回滚。
7. **方剂 wire 形态以 9991 真实 wire 为准**：顶层 `id` 是小写、值为源 `FangYao` 主键数值串；`yaoCount` / `height` / `drinkNum` 是 JSON 数字。旧实现（`ID` 大写 + 0-based 下标 + 数值字符串）只对 10001 形制成立，2026-09-30 的结论已被 9991 抓包否定。
8. **可重复自验**：`scripts/verify-app-wire-golden.mjs`（`yarn verify:app-wire`）用本地 D1 真库直接调这些读函数，与抓包逐字段比对，退出码非 0 即有差异。
9. **写路径清桶按「写后的外键」编排，收在 `src/server/cache/app-write-purge.ts`**：写 handler 只调 `collect*` + `flushAppCacheKeys`。键拼法拆到 `app-cache-keys.ts`——那一层没有 `cloudflare:workers` 依赖，否则 handler 模块在纯 Node 的 unit 测试里根本加载不了。影响范围：`book_info` 写 → 目录 + 该书章节 + 该书方剂（`hot_book` / `book_no` 变化时再加该书全部正文，因为公开档缓存里存的是「按访问门返回空」）；`book_chapter` 写 → 该章正文 + 所属书章节（章标题出现在正文响应里）；正文写 → 该章正文 + 中药目录 + 别名（本草正文进 GetAllZhongYao、`bie_ming` 进别名派生）；`fang_yao` / `fang_yao_body` 写 → 该书方剂；`ming_ci` 不进 Worker 桶，无需清。删除类 handler **必须先收集键再删库**：行一旦删掉就反查不到外键，键会静默漏清。

## 考虑过的选项

- **在读路径里保留 `items` 兜底**：不选。两套模型并行正是要消除的分叉；兜底会让「后台改了 App 看不到」以更隐蔽的形式存活。
- **用 429 静态药名锚点继续筛经疏条目**：不选。锚点是从一次抓包导出的快照，书里新增或改名都会静默漏掉；按原算法重放后不再依赖药名名单（顺序清单是另一回事，它承载的是不可推导的物理序）。
- **经疏行源用 `case_division='bencao'` 定位**：不选。该分组有 4 本书，「神农本草经・(人纪)」另有 385 行有名 body，会把 385 行并进 172 味基线；netcore 的 `CaseTag == BookConst.CASE_TAG(3)` 精确等于经疏一本，故直接按源书号定位，不依赖运营可改的 `case_tag`。
- **`yaoCount` / `caseTag` 在响应层推算**：不选。`yaoCount` 与可见数据无函数关系（318 方仅 7 方巧合相等）；`caseTag` 是业务标签，推算等于丢信息。两者都按源列回填。
- **为省一次迁移把 `case_tag` 留在 `channels.data` 里读**：不选。新模块与 `items`/`channels` 无共享外键是既定约束（ADR-0058/0065），前端 App 端点再回读 `channels` 就重新引入耦合。

## 后果

- 后台编辑新模块表即时影响 App 取数：写 handler 各自清共享桶（决策 9），跨机房的陈旧窗口仍由 TTL 兜底（ADR-0048 语义不变）。
- **写路径清桶已落地**（2026-11-10，工单 t9）：`items` 写路径的旧分派 `purgeAppContentCaches` 连同它的用例一并删除，`writeback-cache.ts` 只留 CDN 标签清理——留着会让「items 写还会影响 App」的错觉继续存在。
- 已知偏差（有据可依，非缺陷）：`fang_yao.fang_text` 有 11 方与抓包不同，差异仅为花括号标记配平（源缺 `}`），去 `{}` 后逐字节相同（0187 已记录）；`fang_yao.source_fang_legacy_id` 与 netcore 9991 数值整体漂移（同一方剂差常数），App 只当稳定标识使用。
- **`GetBookIdFang` 的组成行按方逐条查**（329 方 ≈ 329 次往返）：D1 单语句绑定参数上限 100，一次 `IN (...)` 装不下整本书的方 id，分批取要多一层分片代码；该端点结果进 24h 共享桶，命中后不读库，故按现状保留并记录在案。
