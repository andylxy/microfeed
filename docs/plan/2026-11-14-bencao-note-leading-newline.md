# 功能：本草两书正文与注释在数据层合并（0199 migration 固化）

- **状态**：✅ 已完成（2026-11-14，用户选 A 后闭环）
- **日期**：2026-11-14
- **任务来源**：用户指令「神农本草经·(人纪)、神农本草经疏这两本书的数据：① 将注释的内容在首部添加一个换行，追加到正文下方；② 注意不要丢失注释的格式。」
- **进程日志**：`docs/plan/featureList.md` 2026-11-14 行

## 实现偏差与纠正记录

| 轮次 | 做法 | 结果 |
| --- | --- | --- |
| 第一轮 | 只改 `src/server/catalog/chapters.ts::sectionText()` 的读取层拼接 | 误修：数据库没动 |
| 第二轮 | 直接改本地 D1 真库 `book_chapter_body` 930 行 | 后台内容已合并，但只落在本地实例 |
| 第三轮（A 决策） | 回退第一轮读取层改动 + 新增 `0199` 幂等 migration + 同步测试断言 + 清理遗留库文件 | 三处环境（本地 / 测试 / 生产）由迁移统一承载 |

用户两次反馈：

> 操作了吗.
> 后台检查内容,正文和注释还是分开的.合并后注释为空,要求是如下格式.
> 正文
> 注释

真实需求是**数据本身合并**：`section_text` 变成「正文 + 必要时一个 `\n` + 注释」，`section_note` 清空，后台看板不再出现正文与注释两列。

随后用户选 **A**（新增幂等 migration 固化，接受 `tcm-app-reads.test.ts` 601 味 seed 基线变化、同步更新断言），并确认「上一轮只改读取层代码误修」应当修正回来。本轮据此：

1. `git checkout -- src/server/catalog/chapters.ts tests/unit/server/catalog-contract.test.ts`，两个文件回到 HEAD，`git diff` 为空。数据合并后 `section_note` 为空，原版 `sectionText()` 的 `body + ""` 直接返回合并后的单列内容，不需要任何读取层补丁。
2. 新增 `migrations/0199_data_merge_bencao_section_note.sql`，本地 / 测试 / 生产三处统一由迁移承载。
3. 同步 `tests/worker/tcm-app-reads.test.ts` 的真实种子断言到合并后形态。
4. 清理 D1 目录两个历史遗留文件。

## 需求与量化基线（2026-11-14 本地 D1 只读探针实测）

本地实例 `ctwh-881019-xyz`，主库 `.microfeed/instances/ctwh-881019-xyz/local-state/v3/d1/miniflare-D1DatabaseObject/e60aa8837….sqlite`，用托管 Python 3.13.12 `sqlite3` 以 `mode=ro` 访问。

| 书 | `book_info.id` | `book_no` | `hot_book` | `bencao_yao_name` 非空行 | `section_note` 非空 |
| --- | --- | --- | --- | --- | --- |
| 神农本草经疏 | `OsOP62cyp3j` | `400100` | 0（公开） | 545 | 545 |
| 神农本草经・(人纪) | `ZhuBd0Vj7kl` | `9020000` | 2（会员） | 385 | 385 |

全库 `bencao_yao_name` 非空且未软删的行共 **930 行，只属这两本书**（545 + 385）。这两本书的 `section_text` 是「编号+药名」标题，**正文全在 `section_note`**，且带 11-13 标注写入的 `$码{}` 标记、前导缩进空格、段内 `\n` 分段。

- 神农本草经疏 545 行：`section_note` 首字符 545/545 是空格，`section_text` 543/545 不以换行结尾。
- 神农本草经・(人纪) 385 行：`section_note` 首字符 351 行是 `\n`、15 行空格、19 行其它；`section_text` 385/385 不以换行结尾。
- 930 行里 **含 `\r` 的行数为 0**（`ROWS_WITH_CR: 0`），合并分隔符用单个 `\n` 不会与原有 CR 冲突。
- 930 行里含 `\n` 的行数为 919，含单引号的行数为 0。

## 落点

- **数据层**：本地 D1 真库 `book_chapter_body` 930 行（已合并）；`migrations/0199_data_merge_bencao_section_note.sql` 固化，本地 / 测试 / 生产三处一致。
- **代码层**：不改接口、不改 API 规范、不新增模块 / 表 / 页面 / 权限码；`sectionText()` 与 `catalog-contract.test.ts` 已回退到 HEAD。
- **测试层**：`tests/worker/tcm-app-reads.test.ts` 真实种子断言同步（自造数据用例不受迁移影响）。
- **真库参数铁律**（`docs/agents/local-env.md`）：必须同时带 `--persist-to` 与 instance 的 `--config`。

```bash
PERSIST="$(pwd)/.microfeed/instances/ctwh-881019-xyz/local-state"
CFG="$(pwd)/.microfeed/instances/ctwh-881019-xyz/wrangler.jsonc"
./node_modules/.bin/wrangler d1 execute FEED_DB --local --persist-to "$PERSIST" --config "$CFG" --file <sql>
./node_modules/.bin/wrangler d1 migrations apply FEED_DB --local --persist-to "$PERSIST" --config "$CFG"
```

- **写前备份**：用 Python `sqlite3.backup()` 生成 `…sqlite.bak-20261114-090721`（39,464,960 字节），验证通过后删除；实例目录回到「只有一个 D1 业务库文件」。
- **迁移门禁**：`0199` 编号接续 `0198`（MIG-001 连续）；命名 `NNNN_data_<desc>.sql`（MIG-003）；含 `-- rollback:` 块（MIG-004）；注释不写裸 `ADR-NNNN` 引用，`check-adr` 规则 3 不触发。

### 合并规则

```
section_text_new = section_text_old + SEP + section_note_old
SEP = ''      当 section_text_old 末尾已是 \n / \r，或 section_note_old 首部已是 \n / \r
SEP = '\n'    其余情况
section_note_new = NULL
```

「任一侧已有换行就不叠加」是为了不改动原排版：人纪 351 行注释自带 `\n`，无条件再加会多出一个空行。全文不 `trim()`、不归一换行、不折叠空白（ADR-0062 决策 6）。930 行中 577 行补 `\n`（经疏 543 + 人纪 34），353 行保持原样。

### 幂等 SQL（本地执行与 0199 内含的语句全文）

```sql
UPDATE book_chapter_body
SET section_text = coalesce(section_text, '') ||
      (CASE
         WHEN substr(coalesce(section_text, ''), -1) IN (char(10), char(13)) THEN ''
         WHEN substr(section_note, 1, 1) IN (char(10), char(13)) THEN ''
         ELSE char(10)
       END) || section_note,
    section_note = NULL
WHERE deleted_at IS NULL
  AND bencao_yao_name IS NOT NULL AND bencao_yao_name != ''
  AND section_note IS NOT NULL AND section_note != ''
  AND book_chapter_id IN (
    SELECT bc.id FROM book_chapter bc
    JOIN book_info bi ON bi.book_no = bc.source_book_legacy_id
    WHERE bi.book_no IN ('400100', '9020000')
      AND bc.deleted_at IS NULL AND bi.deleted_at IS NULL
  );
```

SQLite 单条 `UPDATE` 的所有 `SET` 右值取更新前的行值，所以 `section_note = NULL` 不影响前面的拼接。`WHERE` 里的 `section_note IS NOT NULL` 让语句幂等：已合并的行自动跳过（探针 2 行先写、全量再写、迁移又执行一次，均未重复拼接）。

## 影响面

| 对象 | 改动 |
| --- | --- |
| 本地 D1 真库 `book_chapter_body` | 930 行：`section_text` 追加注释、`section_note` 置 NULL |
| `migrations/0199_data_merge_bencao_section_note.sql` | 新增，幂等 + rollback 说明 |
| `local-state/v3/cache/` | 直接改库不触发 `purgeApp*Cache`，按 `local-env.md` 清空缓存文件 |
| `src/server/catalog/chapters.ts` | 第一轮读取层改动**已回退**，回到 HEAD |
| `tests/unit/server/catalog-contract.test.ts` | 第一轮新增用例与 §8 断言**已回退**，回到 HEAD |
| `tests/worker/tcm-app-reads.test.ts` | `GetAllZhongYao` 真实种子 2 处断言同步到合并后形态 |
| D1 目录遗留文件 | 删除 `bbb0c7ba….sqlite`（含 `-shm` / `-wal`）与 `e60aa88374`（0 字节），共 4 个文件；`metadata.sqlite*` 保留 |
| `docs/plan/featureList.md` / 本 plan / `.workbuddy/memory/2026-11-14.md` | 修订 |

后台看板 `BookChapterApp.tsx` 详情取 `body.sectionText`，注释块受 `SHOW_BODY_NOTE_IN_DETAIL=false` 控制；数据合并后 `body.sectionText` 是完整内容、`body.sectionNote` 为 null，后台只看到一整块「正文 / 换行 / 注释」。

### 已知连带影响（A 决策已确认接受）

1. **`getAppAllYao` / `GetAllZhongYao`**：`src/server/tcm/reads.ts:684` 读 `section_text AS title` + `section_note AS note`，按 `\r\n` 聚合 601 味药。经疏 545 行清空 `section_note` 后，`title` 变成合并后的完整内容、`note` 变空串，每味药文本末尾多 1~2 个 `\r\n`、标题与正文之间由 `\r\n` 变为 `\n`。**内容不丢**（原 note 全文在 title 里），601 味数量不变。测试库应用 `0199` 后 seed 形态同步，真实种子断言已按实测前缀更新（本地真库 `400105314 = 14、铁锈\n      $x{味甘}…`、`400106201 = 1、桂枝,桂\n      $x{味辛}…`）。
2. **`getAppChapterContent`**：`text` 现为合并后完整内容，会员档 `note` 现为 `null`。原本 `note` 是会员权益，合并后公开档也能在 `text` 里看到注释全文；`signature = md5(text)` 变化，但 App 按 `signatureId` 缓存后永不重拉（ADR-0044），已下载用户看到的仍是旧内容。
3. **不可逆**：`section_note` 置 NULL 后无法从 `section_text` 精确拆回（353 行两侧原本已有换行、没有唯一分隔符；577 行的分隔 `\n` 与正文内换行同形）。备份已在验证通过后删除；如需回滚，从 `0182_seed_book_chapter_rows.sql` 的 `book_chapter_body` 种子或 11-13 导入源重建这两本书的正文行。

## 验证

未跑 `yarn test` / `typecheck` / `check` / 构建 / dev server（门禁只由用户手动触发）；测试只写不跑。以下全部为只读探针与 wrangler 真实输出。

- 真库自检（`--persist-to` + `--config`）：`items=9506`、`migCount=197`、`maxName=0198_data_retire_page_api_node.sql`，确认连的是 dev 真库。
- SQL 表达式与 Python 合并逻辑逐行比对：`ROWS: 930 SQL_EXPR_VS_PYTHON_MISMATCH: 0`。
- 探针先写 2 行并读回：`note_null=1`，`1、丹砂\n       $x{味甘}，$x{微寒}…`（换行 / 前导缩进 / `$码{}` 保留）。
- 全量写入后 wrangler 汇总（**期望 = 实测，5 个数字全等**）：

| 指标 | 期望 | 实测 |
| --- | --- | --- |
| 参与行数 | 930 | 930 |
| `section_note IS NULL` 行数 | 930 | 930 |
| `SUM(length(section_text))` | 490532 | 490532 |
| `\n` 总数 | 14898 | 14898 |
| `$` 总数 | 12433 | 12433 |

- Python 逐行与备份严格比对：`VERIFIED_OK: 930 / 930`、`NOTE_STILL_NONEMPTY: 0`、`BAD: []`、`RESULT: PASS`。
- `$码{` 标记数：合并前 12432 → 合并后 12432（`$` 总数 12433 = 12432 个标记 + 1 个其它 `$`），格式零丢失。
- 抽样两本各一行（`note_null` 均为 1）：经疏 `400105301 = 1、丹砂\n       $x{味甘}…`；人纪 `902000401 = 1、丹砂,朱砂\n【本经原文】…\n\n【产地】…`（原本自带换行的段落未被叠加）。
- **0199 apply**：迁移列表只列 `0199_data_merge_bencao_section_note.sql` ✅；`d1_migrations` 记账 `197 → 198`、`MAX(name)` 由 `0198_…` 变 `0199_…`；apply 后 5 个汇总数字**完全不变**（幂等，0 行受影响）；未合并残留 `left_over = 0`。
- 回退校验：`git diff --stat -- src/server/catalog/chapters.ts tests/unit/server/catalog-contract.test.ts` 无输出。
- `CODEBUDDY_SAFE_DELETE_ENABLED=0 find …/v3/cache -type f -delete` 已执行，输出 `CACHE_CLEARED`。
- `git diff --check`：exit 0。

## 完成记录

**实际改动**：本地 D1 真库 930 行数据；新增 1 个 migration；回退 2 个代码文件到 HEAD；同步 1 个测试文件断言；删除 4 个遗留 D1 文件；修订 3 个文档。

**证据**（wrangler 真实输出摘录）：

```
🚣 1 command executed successfully.  "results": [{"total":930,"note_null":930,
  "total_len":490532,"total_lf":14898,"total_dollar":12433}]
VERIFIED_OK: 930 / 930   NOTE_STILL_NONEMPTY: 0   BAD: []   RESULT: PASS
Migrations to be applied: 0199_data_merge_bencao_section_note.sql  ✅
d1_migrations: 197 → 198, MAX(name) = 0199_data_merge_bencao_section_note.sql
left_over: 0
```

- **结果**：930 行本草条文在数据层完成合并，后台 `section_text` 为「正文 + 换行 + 注释」单列、`section_note` 为空；577 行补 `\n`、353 行保持原样；标记数与其它字节零丢失。变更由 `0199` 固化到本地 / 测试 / 生产三处环境，读取层误修已回退。
- **遗留**：未启动 dev server 做后台页面截图核对（门禁 / 构建 / dev server 仅用户手动触发），后台形态结论来自数据层 wrangler 读回与 `BookChapterApp.tsx` 字段来源静态核对；`tcm-app-reads.test.ts` 的两处新断言按本地真库实测前缀推导，测试库实际输出未跑测试验证（门禁由用户手动触发）。
