---
name: tcm-marker-annotate
description: 给 microfeed 本地实例的 TCM 书正文批量打 $码{} 内联标记（中药名/剂量/性味/合并药名），逐卷分批，原文一字不动。This skill should be used when the user asks to 给中医书正文加标记、标注药名剂量性味、TCM 内联标记、把某卷某书标成彩色 span，或询问标记码含义、标注规则边界、换一本书怎么配词典。覆盖 抽范围→标注→自校验→出清单→生成参数→写库 的完整六步，及换书/换卷的配置方法。参考实现=《神农本草经疏》(OsOP62cyp3j)，标注规则 SSOT=docs/plan/2026-11-13-shennong-bencao-markers.md。
agent_created: true
---

# TCM 书正文内联标记标注技能（tcm-marker-annotate）

## 0. 这是什么 / 不是什么

给 TCM 书正文批量打 **`$码{文本}` 内联标记**：中药名、剂量、性味属性词、合并药名用码包起来，渲染端 `src/shared/TcmMarkers.ts` 解析成彩色 `<span>`。**原文一字不动**（不增删/不拆字），只加标记外壳；合并药名保留原样、紧跟 `(注:…)` 列拆分项。

- **不是独立存储**：标记就内联写在 `book_chapter_body.section_text` / `section_note` 里。
- **标注是中医药内容判断，不是写代码**：准确率≠人工专家，靠每批「抽查清单」兜底，发现错标按 `receipt_no` 定点修。
- **标记码目录**在 `ext_annotation_markers`（15 枚，后台 `/admin/annotation-markers/` 管理）。本技能只写 `$u/$w/$x/$f`（中药/剂量/性味/方剂）+ 合并药名注。

### 标记码映射（本技能用到的）

| 码 | 含义 | 例 |
| --- | --- | --- |
| `$u{}` | 中药 | `$u{人参}`、`$u{炙甘草}`、`$u{二术}(注:$u{白术}、$u{苍术})` |
| `$w{}` | 剂量 | `$w{三两}`、`$w{五钱}` |
| `$x{}` | 性味属性词（**非**功效词） | `$x{甘寒}`、`$x{味甘微寒}`、`$x{性微寒}` |
| `$f{}` | 方剂（成方名整体） | `$f{小柴胡汤}`、`$f{辰砂六一散}`、`$f{竹叶石膏汤}` |

> `$x` 边界（易错）：**标**性味属性短语（甘寒/苦寒/辛温发散，能写成「味+性」组合）；**不标**功效/治法词（补气/清热/安神，「动作+对象」）。
>
> `$f` 边界（易错，实战踩过）：**方剂整名一个 `$f{}`**，且**优先于药名匹配**——否则「小柴胡汤」会被拆成 `$u{柴胡}`，方剂外壳丢失（见 §3 红线 9）。长方剂名的后缀子串不单独标（`柴胡加龙骨牡蛎汤` 已标整体，其中的「牡蛎汤」不再标）。

---

## 1. 可复用核心 vs 书专属配置

技能分两层，**换书/换卷只动配置，脚本不动**：

```
scripts/                    ← 可复用核心（书无关）
  tokenizer.py              主循环 + 四步公共匹配（前缀+药名/合并/药名/剂量）
  dict_loader.py            加载 <book>.dict.txt 为词表
  flavors.py                性味命名策略：xing / standalone
  annotate.py               通用引擎：originals.jsonl → annotated.jsonl（纯文本，含自校验）
  extract_scope.py          按 profile 从库抽待标原文（只读 mode=ro）
  gen_import.py             标注 jsonl → 参数 JSONL（零 SQL 拼接）
  apply_import.py           ? 占位绑定写库（带 MF_APPLY_CONFIRM 确认门）
  make_checklist.py         抽查清单
config/                     ← 书/批专属（换书加文件）
  shennong.dict.txt         本草药名词典（书级 SSOT，所有卷共用）
  shennong-vol02.profile.txt  卷二批：含汁前缀 + xing 策略 + section_text
  shennong-vol03.profile.txt  卷三~三十批：无汁前缀 + standalone 策略 + section_note
```

### 配置文件格式

**`config/<book>.dict.txt`**（书级词典，三类）：
```
[combined]
二术 = 白术、苍术
[herb]
人参 黄耆 甘草 …
[formula]
小柴胡汤 竹叶石膏汤 桂枝汤 …
```

> `[formula]` 段是**成方名**（整体标 `$f{}`）。tokenizer 把方剂匹配放在药名匹配**之前**（最长优先），否则「小柴胡汤」会被单味药「柴胡」拆开、方剂外壳丢失。词典没有 `[formula]` 段时该功能自动关闭（`formulas` 为空集），向后兼容旧书。

**`config/<book>-<批>.profile.txt`**（批 = 一组同规则范围）：
```
[profile]
source_book_id = OsOP62cyp3j
dict = shennong.dict.txt        # 相对 config/
prefix = 炙生熟炒煨煅制酒盐姜醋蜜焦炭飞陈   # 炮制前缀字（是否含「汁」按批定）
flavor = xing                    # 性味策略名：xing | standalone
column = section_text            # 本批正文所在列
```

**性味策略二选一**（`flavors.py` 命名策略，按书行文选）：
- `xing`：味+性(+发散/伤胃) 整体标 `$x`。序例/主治类叙述文（卷二、续序例）用。
- `standalone`：味甘/性微寒/无毒 三规则 + `STOP_AFTER` 边界，防病证叙述句单字寒热温平误标。药条 note（卷三~三十）用。
- 新书行文不同 → 在 `flavors.py` **加一个命名策略**，不改 tokenizer（不加数据驱动间接层）。

---

## 2. 六步 SOP（每批照此跑）

> 路径默认相对仓库根。脚本在 `scripts/`，先 `cd` 进去或用全路径。写库前**必读 §3 红线**。

### 步骤 ① 抽范围（只读，不触库写）

```bash
cd .workbuddy/skills/tcm-marker-annotate/scripts
python extract_scope.py <批profile> originals.jsonl \
  [--chapter-like '卷之二\_%']
```
- `extract_scope` 按 profile 的 `column` 定抽取判据：`section_text` 批抽「该列非空且 note 空」的无药名类；`section_note` 批抽「note 非空」的有药名药条。
- **`--chapter-like` 含反斜杠转义必须用单引号**：`'卷之二\_%'`，裸 `'卷之二%'` 会误命中卷之二十/二十一。
- **一律不按 `body.is_enable` 筛范围**（本草 body.is_enable 语义与字面相反，见 plan §B3）。
- 产物 `originals.jsonl` 放临时目录（如仓库根 `.agent-tmp/<批>/`），不入库。

### 步骤 ② 标注 + 自校验（纯文本，可反复跑）

```bash
python annotate.py <批profile> originals.jsonl annotated.jsonl
```
- 输出 `annotated.jsonl`（含 `original`+`marked`），并打印标记码计数、0 标记条数。
- **自校验铁律**：去壳+去注释还原必须**与原文全等**（不一致=0）。不一致>0 引擎直接 `SystemExit`，**禁止进入写库步骤**。
- `newline=""` 已内置（防 Windows CR 污染，见 §3 红线 2）。

### 步骤 ③ 出抽查清单（人工核对风格）

```bash
python make_checklist.py annotated.jsonl "卷之二标记清单" checklist.md
```
- 按形态（药名/合并(注)/剂量/药性）抽样，每条列「用到的码」。交用户抽查确认风格。

### 步骤 ④ 生成参数数据（零 SQL 拼接）

```bash
python gen_import.py annotated.jsonl <column> param.jsonl
```
- 值原样落 JSONL（`{receipt_no, value}`），**不在此处拼 SQL**。

### 步骤 ⑤ 写库（⚠️ 危险，先读 §3）

```bash
MF_APPLY_CONFIRM=1 python apply_import.py param.jsonl <column>
```
- `?` 占位绑定，列名走白名单，值不经 SQL 文本拼接。
- **写前必须停 `manage dev`**（独占 sqlite）；或先用 backup API 拷贝演练（见 §3 红线 1）。
- 写完**清 `.microfeed/.../v3/cache/`**，否则站点返回旧响应。

### 步骤 ⑥ 渲染核对

```bash
# 清缓存后 curl 本地站点该卷条目页（is_enable=1 的章），确认：
#   $u 蓝字可跳转(data-tcm-name) / $w 绿剂量 / $x 橙性味，均无 $码{ 残留
```
- 渲染 span class=`mf-mk mf-mk-{u,w,x}`；grep 按 `mf-mk` 类名，**别只按 `data-tcm-kind`**（剂量/性味无此属性、不可跳转）。

---

## 3. 红线（违反即出错，全部实战踩过）

1. **写库前停 dev server**：`manage dev` 独占 sqlite，运行中直写会 WAL 写冲突。要不停服务，用 sqlite3 backup API 拷一份到 `.agent-tmp/` 演练（与运行中 server 不冲突），确认无误再对真库跑。
2. **任何含换行的 SQL/JSONL 生成必须 `newline=""`**：Python Windows 文本模式会把字符串字面量内 `\n` 物理写成 `\r\n`，混入 `\r`（渲染看不出，逐条 diff 才暴露）。脚本已内置，**自己改脚本时别丢**。
3. **值一律 `?` 占位绑定，禁止 SQL 字符串拼接**：单引号转义/CR 两类风险全靠参数化规避（对齐 core-rules「D1 导入一律绑定参数」）。
4. **复核/计数用全码正则 `\$[a-zA-Z]{1,10}\{`**：简化 9 码 LIKE 会漏 q/r/h/s/l/y 等码，误判覆盖数。
5. **引擎自校验 diff=0 才准写库**：去壳+去注释还原≠原文就 `SystemExit`。原文自带历史标记（如 `$m{}`）时两侧都要去壳再比。
6. **精确匹配卷号必须 `LIKE '卷之二\_%' ESCAPE '\'`**：裸 LIKE 误命中「卷之二十」。
7. **不碰 `is_enable` / 不增删行 / 不改 receipt_no**：`getAppAllYao` 有 `JINGSHU_BODY_ORDER` 按 receipt_no 严格校验，只 UPDATE 内容不触发；77 章不在目录是发布状态，非本技能范围。
8. **跳转命中率低是客观结果**：本草药名多异写（丹砂/石钟乳…），约 4/5 只高亮不跳转。预期=高亮为主跳转为辅；提升跳转率须扩 `yao_alia` 别名表（独立任务）。
9. **方剂名必须优先于药名匹配，且要处理「跨壳断裂」**：tokenizer 已把 `$f{}` 方剂匹配放在药名之前（§标记码 `$f` 边界）。但**已标过的文本**（方剂名中间已嵌了 `$u{}`/`$x{}` 壳，如 `小$u{柴胡}汤`）不是纯文本，重跑纯文本引擎救不回来——要用「整段收拢」补丁：把跨壳断裂的方剂名整段（含内部壳）替换成一个 `$f{}`。参考实现 `.scratch/shennong-markers/fangbroken3.py`。三个易错点全踩过：① 子串假阳性（`三黄$u{石膏}汤` 还原「三黄石膏汤」≠词典「三黄汤」，不误标）；② 吞字（`煎$u{生甘草}汤` 还原「生甘草汤」≠「甘草汤」，不能吞「生」字）——**收拢前必须校验「整段去壳后恰好等于方剂名」**；③ 长名后缀不重复标（`泻心汤`⊂`大黄黄连泻心汤`，长名已标即够）。校验还原纯文本时**必须保留壳内文字、只去 `$X{}` 外壳**，把壳内文字整段删掉会让方剂名断裂、漏判（实战踩过：误判「漏网只有 4 条」，实际 68 条）。

---

## 4. 换一本书 / 换一批怎么配

1. **新书**：建 `config/<新book>.dict.txt`（整理该书药名 + 合并药名）。
2. **新批**：建 `config/<新book>-<批>.profile.txt`，填 `source_book_id`/`dict`/`prefix`/`flavor`/`column`。
3. **行文不同致性味规则不适用**：在 `flavors.py` 加命名策略（如 `flavor_<书>`），profile 里 `flavor = <新策略名>`。**别改 tokenizer.py**（它是书无关核心）。
4. **新标记码**（如方剂 `$f{}`）：tokenizer 已支持 `$f{}` 方剂（`[formula]` 词典段 + 优先于药名匹配，见 §标记码映射）。本草经疏已标 `$u/$w/$x/$f`；已标文本里的跨壳断裂方剂名用整段收拢补丁处理（见 §3 红线 9）。要再加别的码，需在 tokenizer 加匹配分支——属改核心，谨慎。

## 5. 参考实现与规则 SSOT

- **参考实现**：《神农本草经疏》`source_book_id='OsOP62cyp3j'`，1040 条已全标（903 含码 + 137 无可标词）。三批回归：卷二 369 / 卷三~三十 545 / 续序例 113，新引擎与已验证产物 marked **不一致 0 条**。
- **标注规则 SSOT**：`docs/plan/2026-11-13-shennong-bencao-markers.md` §标注规则 + §数据完整性与异常核准（含 B1 两类 body 分列 / B2 is_enable / C 跳转率 / D 写入副作用）。
- **历史脚本**：`.scratch/shennong-markers/`（不入库）留有本草经疏原始标注引擎与清单，本技能是其泛化版。