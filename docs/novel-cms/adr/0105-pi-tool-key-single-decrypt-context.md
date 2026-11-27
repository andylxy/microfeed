# ADR-0105: Pi 工具 key 一次解密注入 context + 声明内聚到工具文件

- **状态**：Accepted（2026-11-27，用户明令「按工单顺序执行直到完成」即进入执行授权；设计经双轴审查完善并按 9 张工单实施）
- **实施状态**：代码已实现；**门禁未由用户手动触发，完成状态待门禁复核**（反虚假报备：不标 ✅ 直到有真实门禁输出）
- **依赖**：ADR-0102（工具密钥加密存表）、ADR-0104（配置清单强制完整）
- **被本 ADR 取代**：ADR-0104 的 D1（手写清单真源）/ D2（装载自检查清单），实施时标 Superseded
- **被 ADR-0106 修订**：D2 的声明形状（`{key?, url?, headers?}` → 三字段必填、`false` 为显式关闭）、D3 的「三属性不是格式要求」条与 009 的值形状（`key` / `url` 现在也接受 `false`）
- **相关**：`src/server/pi/tools/registry.ts`、`src/server/pi/tools/shared.ts`、`src/server/pi/tools/<分类>/<工具>.ts`、`scripts/check-pi-tool-config.ts`

## 背景

ADR-0102 定 key 能力时，解密做了两次：

1. **装配门控**（`registry.ts:366-378`）：声明 `key: true` 的工具，装配前读密文并解密一次，只为验证「填的 key 能不能解开」——解不开就跳过注册（fail-closed）。
2. **工具 execute**：工具真要调外部 API 时，再读密文解密一次，拿明文拼进请求。

用户 2026-11-27 指出这是冗余，要求「只做一次解密，把解密的内容给原来的工具赋值」，并进一步要求把 `fooTool: {key: true}` 这类声明从外围清单移到工具本身，使 `PI_TOOL_CONFIG_REQUIREMENTS` 只在工具存在时才表示需要 key。

### 现状基线（全部量化，取自 2026-11-27 源码）

| 项 | 数值 | 证据 |
|---|---|---|
| 对话工具名 `PI_TOOL_NAMES` | **22** | `registry.ts:61-84` |
| builder 源文件数 | **23**（多 `writeTaskUpdate`，执行器专用） | `find src/server/pi/tools -name '*.ts'` 排除 registry/shared/types |
| 执行器白名单 | **5**（其中 4 个与对话共享） | `registry.ts:262-268` |
| 当前声明 key 的工具 | **0 / 22** | `registry.ts:117-140` 只有 `weatherCurrent:{url:true,headers:"optional"}` 一行带配置 |
| 当前声明外部配置的工具 | **1 / 22** | 同上 |
| 当前 key 解密实际执行次数 | **0**（装配 0 + execute 0） | 0 工具声明 key |
| `PiToolContext` 对象字面量 | **3 处** | `registry.ts:433,510`；`pi-tools-registry.test.ts:68,113`（后两处同一测试文件） |
| 门禁规则数 | **7**（001–007） | `check-pi-tool-config.ts:9-28` |
| 门禁 004 的 key 分支执行次数 | **0** | 0 工具声明 key，`declared.length===0 → continue` |
| DB 补齐基线 | **22 行 × 4 配置列 = 88 字段**；实测 2→22 行 | `sync-pi-tool-config-db.ts:154-176`、ADR-0104:39 |

两个硬约束：

- `defineTool()` 的 `ToolRegistration` 类型（`pi-durable/dist/harness/types.d.ts:285-318`）**没有自定义字段**，不能直接在 `defineTool({...})` 里写 `key: true`（tsc 报多余属性）。这是当初把声明放到外围表的根因。
- `PiToolContext`（`tools/shared.ts:41-50`）当前带 `db` / `ownerUserId` / `env` 三个只读字段，`env` 是解密 KEK 来源。

## 决策

### D1 解密一次，明文注入 PiToolContext

装配门控阶段（`resolveToolConfigs`）对声明 key 的工具读密文 + 解密**一次**，结果放进 `PiToolContext` 的新字段 `readonly resolvedKeys: Readonly<Partial<Record<string, string>>>`（键 = 工具名，值 = 解密后的明文 key）。工具 `execute` 从 `ctx.resolvedKeys[TOOL_NAME]` 取明文，不再自己调 `readToolKeyCipher` / `decryptProviderKey`。

键类型用 `string` 而非 `PiToolName`：`PiToolName` 定义在 `registry.ts`，而 `PiToolContext` 在 `shared.ts`；`shared.ts` 反向 import `registry.ts` 会形成循环依赖（`registry.ts:41` 已 import `shared.ts`）。键名约束改由门禁 004（声明了 key 的工具必须真的取 `resolvedKeys[`）+ 用例 7（未声明工具写 key → 0 键）承担。

**键数恒等式（写死，`installPiTools` 装配期断言）**：设 K = 声明 key 的工具数、B = 密文缺/坏被门控跳过的数、D = 被全局禁用跳过的数，则注入的 `|resolvedKeys| = K − B − D`。当前 K=0/B=0/D=0 → 0 键。禁止「所有声明都注入」——否则 K=1/B=1 时出现 1 个幽灵键、注册工具却只有 21 个。两处落点：①门控内明文只在 key/headers/url 三类校验全过后才留存（`registry.ts:407`）；②装配层用同一 `isRegistered` 判定剔除并比对期望键数，不等即抛错（`registry.ts:445-462`）。

**缺失值语义**：`ctx.resolvedKeys[NAME]` 缺失返回 `undefined`；execute 必须 fast-fail（抛 `AppError`），禁把 `undefined` 拼进请求。

**范围限定**：「一次解密」**仅指 key**。headers 保留读库二次解密（1 工具 × M header/请求；M 从 `pi_tool_registry.headers_cipher` 的 JSON 键数取，当前库 0 行时 M=0），url 保留 execute 回落。理由：用户要求针对的是 key 那两次解密，headers 的合并写 + 逐值解密是 ADR-0103 D12 的独立语义，不在本次改造范围。

### D2 声明内聚到工具文件，清单改为派生

不修改上游 `defineTool` 类型。在每个工具文件里给 builder 挂静态声明属性：

```ts
export function fooTool(ctx: PiToolContext) { /* … */ }
fooTool.config = {key: true};   // 声明在工具本身
```

> 形状由 ADR-0106 修订：三个属性全部必填，上面这行现在应写作
> `fooTool.config = {key: true, url: false, headers: false}`。

`PI_TOOL_CONFIG_REQUIREMENTS` 改为从**对话 22 个 builder**（`buildConversationTools()` 装配集）的 `.config` 派生，**不收执行器专用的 `writeTaskUpdate`**——否则派生表 23 行、PITOOLCFG-002 报 1 条、装载自检抛「多余登记 [writeTaskUpdate]」。

**完整性保障（审查后新增，原文档声称「tsc 与装载自检拦」但无机制支撑，必须补）**：

1. 定义 `type BuilderWithConfig = ((ctx: PiToolContext) => ToolRegistration) & {readonly config: PiToolConfigRequirement}`；builder 集合标注 `: Record<PiToolName, BuilderWithConfig>`（非 `satisfies`），漏建 1 个 builder 或某 builder 漏挂 `.config` → 在 `CONVERSATION_BUILDERS` 字面量处报属性缺失（注意拦截点在集合字面量，非各工具文件的赋值点；`.config` 是函数属性赋值、无 `satisfies`，错键的 excess-property 检查经变量中转会失效，靠自检 + 009 兜）。
2. 新增装载自检 `assertEveryBuilderHasConfig()`：遍历 22 个 builder，检查 `.config` 存在且为对象（22 次检查），缺 1 个抛 1 个错，含工具名。
3. 门禁新增 1 条静态检查（PITOOLCFG-008）：22 个工具各自的定义文件里，必须有一行**代码行**（非注释）匹配 `.config = {`，且位置在本文件 `defineTool(` 之后，0 漏挂。**定位是静态镜像，不是第一道拦截**：实测删掉 `timeNowTool.config = {}` 时，第 2 条的装载自检在 import 期先抛「工具 builder 缺少 config 声明：[timeNow]」、进程 exit 1，008 根本没机会报告；008 覆盖的是「自检被移除或绕过」的情形。ADR 初稿把 008 写成「漏挂由 008 抓」属于过度归因，据实更正。

`assertConfigRequirementsCoverAllTools()`（`registry.ts:170-181`）在派生后**并未变成空检查**：它比对「派生表键集」与 `PI_TOOL_NAMES`，等价于交叉校验 `CONVERSATION_BUILDERS` 与名单是否一一对应（漏建 / 多建各报 1 类错）；类型系统已拦字面量，本函数兜 `as any` 与清单被整体替换。它管不到的只有「值」——某个 builder 的 `.config` 是否存在、是否被注释掉，由 D2 的三条保障承担。PITOOLCFG-001/002 同理：比对派生表与名单，非恒真。

### D3 门禁规则语义同步

- **PITOOLCFG-001/002**：校验对象从「手写清单 ↔ 名单」改为「派生表 ↔ `PI_TOOL_NAMES`」——等价交叉校验 builder 表与名单一一对应，**不是恒真**（漏建报 001、多建报 002）；它管不到「每个 builder 是否真挂了 `.config`」，由新增的 008 补位。
- **PITOOLCFG-004**：key 类从「源码调 `readToolKeyCipher`」改为「源码取 `ctx.resolvedKeys`」。判定先用 `codeLines()` 滤掉整行注释（`//`、`/*`、` *` 开头），再逐行匹配 `/\bresolvedKeys\s*\[/u`——一步覆盖 `ctx.resolvedKeys[`、`context.resolvedKeys[`、先解构 `const {resolvedKeys} = ctx` 再 `resolvedKeys[` 三种命名形态，且注释里写一句不算消费端。不做全文注释剥离：URL 字面量里的 `//` 会被误当注释起点，把其后代码整段吃掉。
- **PITOOLCFG-006/007**：模板骨架加 `.config` 声明 + `resolvedKeys` 消费示例。007 的实际检查面只有声明了 `url` 的工具（`if (requirement.url !== true) continue`，当前 1 个），验 `const ENDPOINT` / db 空回落三元 / `new URL`+`searchParams.set` 三要素；它不检查 key，key 的消费由 004 的 `resolvedKeys[` 分支覆盖。
- **PITOOLCFG-009**（2026-11-27 用户要求「三属性必须能检查」时新增）：008 只验「有 `.config = {`」，不验里面写什么、挂在哪个 builder 上，两类漏网它抓不到——① 键名拼错（`keys: true` / `header: "optional"`）：派生层只认 `key`/`url`/`headers` 三键，错键静默失效，管理页少一个输入位无人报错；② 挂到同文件另一个 builder 上：TS 完全合法（两个 builder 都可以是 `BuilderWithConfig`），派生表读不到该工具的声明，配置能力静默消失。本条规定：键名 ⊆ `{key,url,headers}`、值形状、`.config` 左侧标识符必须等于 `CONVERSATION_BUILDERS` 里登记的 builder 名（工具名↔builder 映射从 `registry.ts` 文本解析，不 import 该常量以免门禁连带执行装配层）。红→绿实证：把 `weather/current.ts` 的 `headers` 改成 `header` → `PITOOLCFG-009 ... 未定义键 "header"` + EXIT 1；改回 → EXIT 0。**值形状由 ADR-0106 扩大**：`key` / `url` 现在接受 `true` / `false`，`headers` 接受 `false` / `"optional"` / `"required"`，并新增「三键齐全」与「重复声明」两条判定。
- **三属性必填（ADR-0106 取代原「不是格式要求」表述）**：`.config` 原来是「消费能力声明，只写真消费的类型」，可选字段导致「不需要」与「忘了写」同形。ADR-0106 改为三字段全部必填、`false` 表示「明确不读」；`weatherCurrent` 现在是 `{key: false, url: true, headers: "optional"}`——`key` 写 `false` 而不是省掉，补 `key: true` 仍会触发 004 报红 + 装配门控跳过该工具。
- **红→绿实证**：当前 0 工具声明 key，004 的 key 分支从未被真实工具触发。改造后用夹具临时给 1 个工具挂 `{key:true}`（并改派生表）→ FAIL 1 条；补 `ctx.resolvedKeys[TOOL_NAME]` → PASS。两次运行期望退出码 1 / 0。

### D4 管理页与写端点不变（修正原表述）

原文档写「写端点读派生的 `needsKey` 标注」**与源码不符**：3 个写端点（`key.ts`/`url.ts`/`headers.ts`）调用 `assertConversationToolName`（`agent-preset-handlers.ts:87-91`），只查 22 工具名，**0 处**查 requirements。行为实况：

- 22/22 工具全可写；当前 0 声明 key → 22/22 写入仅存储不生效，每工具 2 字段（cipher + hint）→ **44 字段**无效数据；方案后 1 声明 → 21/22、**42 字段**。
- UI 标注「提交后仅存储，不影响运行」（ADR-0104 D3）是有意设计，本 ADR 不改。
- 派生的 `needsKey` 只用于**列表展示**（`agent-preset-handlers.ts:208`），非写端点门槛。

### D5 执行器路径约束

`executorToolset` 装配 **5 个工具**（4 个与对话共享 + `writeTaskUpdate` 专用），**0 处**调 `resolveToolConfigs`、**0 处**注入 `resolvedKeys`。约束：**key 声明仅限对话独占工具**；若将来要给执行器共享工具声明 key，必须同步改执行器装配注入，否则该工具在执行器路径取不到明文。

### D6 陈旧明文与轮换（量化窗口）

| 场景 | 改前（execute 现读） | 改后（context 注入） |
|---|---|---|
| 管理员改 key（写 1 行 2 字段：cipher + hint，hint 长 5） | 下一次调用即新值，陈旧窗口 **0** | 直到 DO 重建，陈旧副本 **N 份**（N = 活跃 DO 数，1 会话 = 1 DO） |
| KEK 轮换 | 下一次解密即失败，fast-fail | 老 DO 用旧明文继续发请求，可能静默 401 |
| `onWake` | — | **0 次**重建 registry（`pi-durable/harness/types.d.ts:670-679`），不刷新 |

N 的取数口径：`pi_session` 近 5 分钟有活动行的 `COUNT(*)`（当前缺具体值，实施时从库取）。不加主动失效机制（成本高于收益），接受陈旧窗口为已知代价。

### D7 数据异常场景核准表（12 项，双轴审查要求）

| # | 场景 | 触发条件 | 量化影响 | 判定 |
|---|---|---|---|---|
| 1 | 派生源含执行器工具 | 从 23 builder 派生 | 派生表 23 行，PITOOLCFG-002 报 1 条，自检抛 1 错 | 只用 22 对话 builder（D2） |
| 2 | 漏挂 `.config` | 1 个 builder 缺属性 | 当前文档下 tsc 0 error / 自检 0 error / 门禁 0 条 → **1 工具静默失效** | 补 D2 三条保障，0 漏挂 |
| 3 | `piToolMeta()` dummy context | resolvedKeys 改必填 | 3 处字面量缺字段 → tsc 3 error；静态属性定义期赋值，22 个 builder 中 0 个在定义期读 context → dummy 异常概率 0 | 补 3 处字面量 + 约束「仅 execute 读」 |
| 4 | 幽灵键 | K=1 且 B=1 或 D=1 | 无恒等式时 resolvedKeys 1 键、注册 21 工具，差 1 | D1 恒等式 + 3 用例 |
| 5 | 陈旧明文 | 改 key 后老 DO | N 份旧明文，onWake 0 次重建 | D6，接受 |
| 6 | 一次解密边界 | headers 仍二次 | 1 工具 × M header/请求 | D1 范围限定 |
| 7 | 执行器零注入 | 共享工具声明 key | 5 工具 0 注入 | D5 约束 |
| 8 | 门禁 004 正则 | 3 种 context 命名 | 宽松 `/resolvedKeys/` 会被注释命中：注释写 1 行即 1 次误判 | D3 代码行过滤 + `/\bresolvedKeys\s*\[/u` |
| 9 | 写端点无效数据 | 未声明工具填 key | 当前 44 字段，方案后 42 字段 | D4，有意设计 |
| 10 | 派生表顺序 | `Object.keys()` 变化 | 4 个消费点中 0 个受影响（门控/列表/门禁计数/DB 同步均不依赖顺序）；测试已排序比较 → 0 失败 | 补未排序断言 1 条 |
| 11 | header 合并写冲突 | `{headers, remove}` | **0 冲突**（headers 不进 resolvedKeys） | D1 边界声明 |
| 12 | 0 key 红→绿 | 当前 0 声明 | 夹具对 builder `.config` 0 触达；需改 2 处 + 10 处断言 + 3 处字面量 = **15 处** | D3 红→绿 + plan T8 ≥10 用例 |

## 代价与风险（量化）

1. **明文 key 存活窗口变大**：改前 = execute 调用期；改后 = DO 会话期（N 份，N = 活跃会话数，当前 0 key → 0 份）。参数 schema 字段数 = 22 工具各 1 组，**0 处**含 key，模型拿不到；可访问 `PiToolContext` 的文件数从 `src/server/pi/tools/**` 取（实施时用 `grep -rl PiToolContext` 计）。用户 2026-11-27 拍板接受。
2. **改动面 36 文件（非「约 34」）**：4 核心 + 23 builder + 3 门禁/模板/gate-subset + 5 测试 + 1 ADR = 36；其中 22 个对话 builder 各加 1 行 `.config = {}`（21 个相同），第 23 个 `writeTaskUpdate` 不参与派生。
3. **ADR-0104 D1/D2 标 Superseded**：声明真源从「外围手写清单」改为「工具自身声明 + 派生表」，检测力变化见 D2。
4. **性能非主因**：当前 0/22 声明 key → 装配解密 0 次/会话、execute 解密 0 次/调用。设未来 N 个 key 工具、每会话每工具平均 M 次调用，解密由 `1+N×M` 降为 `1` 次，减少 `N×M` 次。单次 AES-GCM 耗时**未实测**（缺数据，取数命令：本地 microbenchmark 10 万次 `decryptProviderKey` 计时）；装配频率 = 每 DO 实例 1 次（`PiHarness._open()` 的 `#opening` 单例缓存，`agents/dist/harness/pi/index.js:437-450`）。性能数字缺实测，不据此下结论；本次改造的确定收益是代码内聚（key 消费点从 2 处降为 1 处）。

## 备选方案（量化对比）

| 方案 | 改动文件 | 声明位置 | 检测力 | 结论 |
|---|---|---|---|---|
| **A（采纳）** | **36**：4 核心 + 23 builder + 3 门禁/模板 + 5 测试 + 1 ADR | 工具文件 `.config` + 派生 | 漏挂 1 个 → tsc 1 error + 自检 1 error + 门禁 1 条（补保障后） | 用户拍板，满足「工具不存在即不表示需要 key」 |
| B（否决） | **10**：registry + shared + 门禁 + 3 测试 + 模板/docs | 仍在 `registry.ts` 手写表 | 保持现状 1 类 | 声明仍是第二真源，不满足用户语义 |
| C（否决） | **0** | 现状手写表 + 两次解密 | 现状 | 用户判定冗余，要求消除 |

> 已删除原文档「1–1.5 天」工作量评判（项目规则禁评判工作量），改以上文件数与检测力对比。

## 实施前置

按项目开工前置门：本 ADR → `featureList.md` 加行（📋规划中）→ 复制 `feature-template.md` 建 plan → **交用户确认后才动代码**。测试只写不跑，门禁只由用户手动触发。设计已经双轴审查完善，发现的 8 条硬违反与 29 条 Spec 发现已逐条核准；不成立或数字有误的已修正（如 `PiToolContext` 字面量实为 3 处非 4 处）。

## 代码实现后的第二轮双轴审查（2026-11-27，固定点 `8222a21`）

对 33 改 + 4 新文件跑双轴审查，17 条发现里 6 条经回源码核实成立并已修：

| # | 缺陷 | 影响（改前） | 修复 |
|---|---|---|---|
| 1 | 幽灵键残留 | key 好 + headers 坏 → 工具不注册但明文留 `resolvedKeys`，K−B−D 不成立 | 明文改为三类校验全过后才留存（`registry.ts:407`）+ 装配层 `isRegistered` 双条件剔除（`registry.ts:445`） |
| 2 | 恒等式无断言 | 文档写「必须有断言」，代码 0 处断言 | 装配期算期望键数并比对，不等抛错（`registry.ts:455-462`） |
| 3 | 008 判定过松 | 注释写一行 `.config = {` 即 PASS；文件级拼接让多 builder 蒙过 | 只看代码行 + 必须在本文件 `defineTool(` 之后 |
| 4 | 004 判定过松 | 正则前缀整组可选，退化成 `resolvedKeys[`，注释命中即过 | `codeLines()` 滤整行注释后逐行匹配 |
| 5 | 测试引用未导入符号 | 用例 5 用 `setToolEnabled` 未 import → TS2304，整文件红 | 补 import；用例改名并在语义上对齐「门控不读禁用位」 |
| 6 | 规格测试断言已删字面量 | 断言 `registry.ts` 含 `weatherCurrent: {url: true...}`，该串已迁到工具文件 → 必红 | 改为断言 `weather/current.ts` 的 `.config`，并反断言 registry 不含旧字面量 |

同时消除一处重复：`buildConversationTools()` 改为从 `CONVERSATION_BUILDERS` 派生（`registry.ts:484-486`），删掉 `businessReadTools` / `writeTools` 两个聚合器——加工具从「改 4 处」降为「改 2 处（`PI_TOOL_NAMES` + `CONVERSATION_BUILDERS`）+ 1 个工具文件」。

**红→绿实证（agent 自验，非验收证据；正式验收仍由用户手动触发 `.microfeed-gate-subset`）**：

| 注入 | 门禁反应 | 还原 |
|---|---|---|
| `timeNowTool.config = {key: true}` + 消费只写在 `// ctx.resolvedKeys[TOOL_NAME]` 注释里 | `PITOOLCFG-004` 报 1 条，EXIT=1（收紧前的正则会把注释当消费端、PASS） | EXIT=0 |
| 同上，但补一行真实 `void (context.resolvedKeys[TOOL_NAME])` | 无违规，输出「2 个声明外部配置，声明与消费端一致」，EXIT=0 | — |
| 把 `timeNowTool.config = {}` 改成注释 | 装载自检抛「工具 builder 缺少 config 声明：[timeNow]」，EXIT=1（008 未触发，见 D2 第 3 条） | EXIT=0 |
