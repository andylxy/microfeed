# ADR-0107: ENDPOINT 定为工具文件的标准端点常量，门禁 PITOOLCFG-010 强制两形态

- **状态**：Accepted（2026-11-27，用户明令「ENDPOINT 也作为工具模板，标准变量，标准名称。添加工具检查门禁里。必须为一个检查点。将工具缺少补回为标准」）
- **依赖**：ADR-0103（url 外置）、ADR-0106（`.config` 三属性必填）
- **相关**：`scripts/check-pi-tool-config.ts`、`src/server/pi/tools/<分类>/<工具>.ts`（22 个）、`docs/pi/pi-tool-template.md`、`docs/pi/add-tool-onboarding.md`

## 背景

ADR-0103 起端点可外置，`execute` 读库 `base_url`、空则回落代码默认值。那个默认值此前只有一个工具需要：

| 事实 | 改前 |
|---|---|
| 声明 `url: true` 的工具 | 1 个（`weatherCurrent`） |
| 声明 `url: false` 的工具 | 21 个（纯内部 D1 读写） |
| 代码里出现 `const ENDPOINT` 的文件 | 1 个（`weather/current.ts:26`） |
| 端点常量命名 | 统一叫 `ENDPOINT`，但**只有一条门禁正则**（PITOOLCFG-006/007 的 `URL_SPEC_MARKERS`）间接约束 |

三个缺口：

1. **标准名没有独立检查点**。`ENDPOINT` 的形态只出现在 006（模板要素）与 007（`url: true` 的存量工具）里，是「带配置工具」的附带条件。新增一个 `url: false` 的工具，写不写端点常量、叫什么名字，门禁一句话都不说。
2. **个性名没人拦**。ADR-0103 记录过天气工具历史上叫 `OPEN_METEO_ENDPOINT`，改名后没有规则禁止下一个人再造一个 `WEATHER_BASE_URL`。名字一旦分叉，「按标准常量找端点」就不再成立。
3. **内部工具的「无端点」是隐式的**。21 个内部工具文件里没有任何关于端点的字面信息，只能靠读代码或查 `.config` 才知道它不联网。

## 决策

### D1：`ENDPOINT` 是标准常量名，禁个性名

端点常量一律叫 `ENDPOINT`，每个工具同名、只值不同。`OPEN_METEO_ENDPOINT`、`WEATHER_BASE_URL` 这类一律报红。判定正则是「大写常量且以 `_ENDPOINT` 结尾」（标准 `ENDPOINT` 本身不匹配，因为它前面没有前缀）。

### D2：两种形态按 `url` 声明二选一

| `url` | 源码形态 | 含义 |
|---|---|---|
| `true` | 代码行 `const ENDPOINT = "https://…"` | 真实回落值，`execute` 里 `stored === null \|\| stored === "" ? ENDPOINT : stored` |
| `false` | 块注释占位 `ENDPOINT = ""` | 显式声明「本工具不连外部端点」 |

**为什么 `url: false` 不写代码态空串**：`tsconfig.json` 继承 `astro/tsconfigs/strictest`，其中 `noUnusedLocals: true`。内部工具不引用端点，`const ENDPOINT = ""` 会直接报 `TS6133`（声明未使用）。要压掉它只能 `export` 或 `void ENDPOINT`，两者都是为绕过检查而写的假引用，属 workaround。注释占位不进编译，既保留标准位置与标准名，又让「不需要端点」与「忘了写」可区分——与 ADR-0106 三属性必填同一哲学。

注释占位不是「注释假装有代码」：ADR-0105/0106 里 `codeLines()` 滤注释是为了防「注释里写一句假装挂了 `.config` / 假装有消费端」，本处的注释**本身就是规范要求的内容**，两种用途不冲突。

### D3：门禁 PITOOLCFG-010，四类判定

| 场景 | 报什么 |
|---|---|
| `url: true` 但没有代码态 `const ENDPOINT = "https://…"` | 缺真实默认值（注释占位不算） |
| `url: true` 却写了注释占位 | 形态矛盾：开了外置就必须给真值 |
| `url: false` 但没有注释占位 | 缺「不连外部端点」声明，与漏写不可区分 |
| `url: false` 却留了代码态 `const ENDPOINT` | 形态矛盾：不外置就不留死常量 |
| 出现 `XXX_ENDPOINT` 个性名 | 违反 D1 标准名 |

### D4：定位用 `.config` 归属文件，不用 `filesDefiningTool`

`filesDefiningTool(name)` 按「文件内容含工具名」匹配，`proposal/propose-task-complete.ts` 的注释提到 `writeTaskComplete` 就会被后者的搜索命中，取 `files[0]` 会定位到错文件（实测红测时 `writeTaskComplete` 被报到 `propose-task-complete.ts`）。010 改用「`.config` 赋值所在文件」定位，与 009 的 `builderByName` 同源。

### D5：补齐范围为 22/22

1 个代码态真值（`weatherCurrent`）+ 21 个注释占位。红测实测：加 010 后先报 21 条（内部工具全缺占位），补齐后 0 条。

## 后果

**正面**

- 端点常量有唯一标准名与唯一位置，新增工具照抄模板即可，不需要判断「我该不该写端点」。
- 「不连外部端点」从隐式变显式，读工具文件第一眼就知道它联不联网。
- 门禁覆盖 `url: false` 的 21 个工具——这是 006/007 完全没管的面。

**负面**

- 每个内部工具多一行注释。21 行注释不参与编译，是纯文档成本。
- 注释占位的正则判定比代码态弱（只验 `ENDPOINT = ""` 出现在注释里，不验语义）。可接受：形态矛盾与个性名两类反例都有独立判定。

## 数据核准（改前 → 改后）

| # | 项目 | 改前 | 改后 | 验证 |
|---|---|---|---|---|
| 1 | 有 `const ENDPOINT` 代码态的文件 | 1 | 1（`weather/current.ts`） | `grep -rn 'const ENDPOINT'` |
| 2 | 有注释占位的文件 | 0 | 21 | `grep -rn 'ENDPOINT = "";'` = 21 |
| 3 | 端点覆盖 | 1/22 | 22/22 | 门禁成功输出「22/22 个工具 ENDPOINT 标准声明齐全」 |
| 4 | 门禁检查点 | 009 | 010 | `yarn pi:config-check` |
| 5 | 红测 | — | 21 条 PITOOLCFG-010，EXIT=1 | 补齐前实跑 |
| 6 | 绿测 | — | 0 条，EXIT=0 | 补齐后实跑 |
| 7 | `tsc --noEmit` | 0 | 0 | 注释占位不触发 `noUnusedLocals` |
