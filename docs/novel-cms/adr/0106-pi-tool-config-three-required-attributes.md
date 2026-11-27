# ADR-0106: Pi 工具连接配置声明改为三属性必填（布尔显式）

- **状态**：Accepted（2026-11-27，用户明令「重新分析上面的要求及修正已经过期的文档。模板以其他工具，并且添加上明确详细参数说明，必须按规范修正」即授权执行）
- **依赖**：ADR-0102（工具密钥加密存表）、ADR-0103（url / headers 外置）、ADR-0104（配置清单完整性）、ADR-0105（声明内聚到 builder + key 一次解密）
- **被本 ADR 修订**：ADR-0105 D2 的声明形状（`{key?, url?, headers?}` → 三字段必填）、ADR-0105 D3 的「三属性不是格式要求」条、ADR-0103 D4 的 `{key?, url?, headers?}` 形状、ADR-0104 的 `hasExternalToolConfig` 判定口径
- **后续**：ADR-0107（`ENDPOINT` 标准常量名 + PITOOLCFG-010）
- **相关**：`src/server/pi/tools/shared.ts`、`src/server/pi/tools/registry.ts`、`src/server/pi/tools/<分类>/<工具>.ts`（22 个）、`src/server/pi/agent-preset-handlers.ts`、`scripts/check-pi-tool-config.ts`、`docs/pi/pi-tool-template.md`、`docs/pi/add-tool-onboarding.md`

## 背景

ADR-0105 把配置声明从 `registry.ts` 的外围清单搬到工具文件的 `builder.config` 上，但沿用了可选字段形状：

```ts
interface PiToolConfigRequirement {
  readonly key?: true;
  readonly url?: true;
  readonly headers?: "optional" | "required";
}
```

三个属性都可缺省，于是「不需要这类配置」和「忘了写这类配置」在类型与运行时完全同形。用户 2026-11-27 指出三件事：

1. 语义要按布尔读：`key: true` 才是需要 key、`key: false` 就是不需要；`url` 同理；`headers` 只在 `"optional"` / `"required"` 时表示会用自定义头。
2. 这三条要能被机器检查，不能靠人自觉。
3. 模板与**所有已有工具**都要按新规范改到位，过期的设计文档要一起修，不能留着旧口径。

可选字段形状的三条实际缺陷（都不是假设）：

- **漏写静默**：少写 `key` 与写 `key: false` 派生结果相同，管理页无法确定该子区该说「不需要」还是「没声明」。22 个工具里 21 个原来是 `{}`，正是这种不可区分状态。
- **拼错静默**：`{keys: true}` 在 TS 下是多余属性（对象字面量直赋才报错，经变量中转就不报），派生层只认三键，错键直接失效。
- **文档自相矛盾**：ADR-0105 D3 写了「三属性不是格式要求」，而用户要的是「三属性必须齐全、必须能检查」。规范必须单向，不能一边说可选一边说必填。

### 现状基线（量化，2026-11-27 改前）

| 项 | 改前数值 | 证据 |
|---|---|---|
| 对话工具数 | 22 | `registry.ts` `PI_TOOL_NAMES` |
| `.config = {}` 的工具 | 21 | `grep -rn '\.config = ' src/server/pi/tools/` |
| 只写两属性的工具 | 1（`weatherCurrent: {url: true, headers: "optional"}`） | `weather/current.ts:127` |
| 声明 `key: true` 的工具 | 0 | 同上 |
| 三属性齐全的工具 | 0 / 22 | 无一行写全三键 |
| 门禁 009 的允许值 | `key` / `url` 只接受 `true`；`headers` 只接受 `"optional"` / `"required"` | `check-pi-tool-config.ts` `CONFIG_VALUE_SPEC` |

## 决策

### D1 三属性必填，`false` 表示「明确不读」

```ts
export interface PiToolConfigRequirement {
  readonly key: boolean;
  readonly url: boolean;
  readonly headers: false | "optional" | "required";
}
```

三字段全部必需（去掉 `?`）。`false` 不是「没配」，是「明确不读这一列」——装配门控读到 `false` 时零数据库查询、零解密。

| 属性取值 | 语义 | 读哪列 | 门控行为 |
|---|---|---|---|
| `key: true` | 调这个服务要外部密钥 | `api_key_cipher` + `api_key_hint` | 装配期解密一次注入 `resolvedKeys`；缺或解不开 → **跳过该工具** |
| `key: false` | 不需要密钥 | 不读 | 不参与解密，不进键数恒等式 |
| `url: true` | 端点可外置，代码必须有 `const ENDPOINT` | `base_url` | 空 → 照常注册、execute 回落 `ENDPOINT`；非空非 https → **跳过** |
| `url: false` | 端点写死在代码里 | 不读 | 管理页填了也不生效 |
| `headers: "optional"` | 允许自定义头，填不填都能跑 | `headers_cipher` | 缺 → 照常；坏 → **跳过** |
| `headers: "required"` | 自定义头是前提 | `headers_cipher` | 缺或坏 → **跳过** |
| `headers: false` | 不使用自定义头 | 不读 | 不发自定义头 |

### D2 `headers` 的第三态用 `false`，不用 `"none"`

两种写法都能表达「不使用」，选 `false` 的理由是可归约到一套判定：装配门控里 `key` / `url` 判 `=== true`、`headers` 判 `!== false`，三处判定只涉及两种形态，不会出现「三个属性三种比较方式」。代价是类型上是混合联合（`false | "optional" | "required"`），比三个布尔多一层；换来的是 `optional` / `required` 的强度语义不必拆成第二个字段（如 `headers: boolean` + `headersStrict: boolean`，那是 4 种组合里 1 种非法，需要在装载期额外排非法态）。

### D3 判定点全部改成读布尔值

| 位置 | 改前 | 改后 |
|---|---|---|
| `hasExternalToolConfig` | `key !== undefined \|\| url === true \|\| headers !== undefined` | `key \|\| url \|\| headers !== false` |
| `resolveToolConfigs` key 分支 | `if (req.key !== undefined)` | `if (req.key)` |
| 同上 headers 分支 | `if (req.headers !== undefined)` | `if (req.headers !== false)` |
| 同上 url 分支 | `if (req.url === true)` | `if (req.url)` |
| `installPiTools` 恒等式 K | `key !== undefined` | `.key`（真值为 `true`） |
| `listPiToolsHandler` 的 `needsKey` | `req?.key !== undefined` | `req?.key === true` |
| 同上 `headersMode` | `req?.headers ?? null` | `req !== undefined && req.headers !== false ? req.headers : null` |
| 门禁 004 的「声明了」 | `requirement[kind] !== undefined` | `kind === "headers" ? headers !== false : requirement[kind] === true` |

恒等式语义不变：`|resolvedKeys| = K − B − D`，K 现在只数 `key: true` 的工具。

### D4 三道拦截各加一层，装载自检从「有对象」升到「三键齐全 + 值合法」

| 拦截 | 改前拦什么 | 改后拦什么 |
|---|---|---|
| 类型 `BuilderWithConfig.config` | 漏挂 `.config` | 漏挂 + 漏写任一属性（属性必填） |
| `assertEveryBuilderHasConfig()` | `config` 不是对象 | 未挂、三键缺项、`key` / `url` 非布尔、`headers` 不在 `false / "optional" / "required"` |
| PITOOLCFG-008 | 文件里没有 `.config = {` 代码行 | 不变（整行都没挂的静态镜像） |
| PITOOLCFG-009 | 键名白名单、值形状、挂载归属 | 上述 + **三键齐全** + 同一键重复声明 |

装载自检的错误文案改成逐工具列问题：`工具 builder 的 config 声明不合规：timeNow: 缺少 key`。

### D5 22 个工具文件全部改写，注释写明关闭原因

- 21 个内部工具：`{key: false, url: false, headers: false}`，前置一行注释「三属性全关：只查内部 D1 表 / 写内部 D1 表，不读 key / base_url / headers_cipher」。
- `weatherCurrent`：`{key: false, url: true, headers: "optional"}`——Open-Meteo 免密钥（`weather/current.ts:12`），故 `key` 必须为 `false`；写成 `true` 会因缺少 `resolvedKeys[` 消费点被 004 报红，且装配门控因 `api_key_cipher` 为 NULL 跳过该工具，工具从所有 agent 消失。

### D6 管理页结构不变，只改判定来源

`PiToolsTab.tsx` 的 22 个工具同构三输入位（PITOOLCFG-005 守）保持不变；`needsKey` / `needsUrl` / `headersMode` 三个字段名保留，语义改成「值为 true / 非 false 时为 true」，`headers: false` 映射为 `headersMode: null` → 前端「不使用」徽章。前端零改动。

## 数据异常核准表（8 项）

| # | 场景 | 触发条件 | 量化影响 | 处置 |
|---|---|---|---|---|
| 1 | 漏写某属性 | 1 个 builder 少写 `key` | tsc 1 error；装载自检抛 1 条（实测 `timeNow: 缺少 key`，EXIT 1）；009 报 1 条 | D1 + D4 |
| 2 | 写 `headers: "none"` 或 `headers: true` | 手写错值 | 009 报「只能是 false / "optional" / "required"」1 条；tsc 1 error | D4 |
| 3 | 同一键写两次 | 复制粘贴残留 | 009 报「重复声明 X」1 条，后写覆盖前写 | D4 |
| 4 | 内部工具误开 `key: true` | 复制模板没改 | 004 报 1 条（无 `resolvedKeys[`）；即使绕过，门控因 `api_key_cipher` NULL 跳过该工具 | D3 + D5 |
| 5 | 22 个工具三类全关（极端） | 所有工具都写 false | `resolveToolConfigs` 筛选后 `names.length = 0` → 0 次查询、0 次解密，直接返回空集 | 保留该短路 |
| 6 | `headers: false` 但库里有旧 `headers_cipher` | 先配头后改声明 | 工具不读，请求不带头；管理页显示「不使用」徽章，库里残值不参与门控 | 已知：残值不清理（需单独迁移） |
| 7 | `key: false` 但库里有旧 `api_key_cipher` | 先配 key 后改声明 | 不解密、不进 `resolvedKeys`、不进恒等式；`\|resolvedKeys\| = K − B − D` 中 K 不含它 | 同上 |
| 8 | 管理页 getter 与派生表脱节 | 有人手改 `needsKey` 表达式 | 004 只查工具源码，不查 handler；靠本 ADR D3 表格逐行对照 + `pi-tool-key.test.ts` 断言 `needsKey` 取值 | 保留用例覆盖 |

## 后果

**正面**

- 「不需要」与「忘了写」在类型、装载期、门禁三层都可区分，漏写不再是静默失效。
- 三属性齐全后，管理页对每个工具的三个子区都能给出确定结论（会用 / 不使用），不靠读代码猜。
- 门禁 009 的判定面从「键名 + 值」扩展到「键名 + 值 + 齐全 + 归属 + 重复」，一次覆盖 5 类手写错误。

**负面 / 代价**

- 22 个工具文件各多 1 行注释 + 三条属性，diff 面 22 文件；后续加工具必须写三键，不能偷懒省略。
- `headers` 类型是混合联合而非纯布尔，读代码时要知道 `false` 是第三态。
- 库里可能残留「声明为 false 的那一列的旧值」（异常表 6/7），当前不清理，靠管理页标注「不使用」告知。

## 验证（脚本自验，不是验收证据）

只读探针 `.agent-tmp/probe-config.ts`（import `registry` 会连带跑装载自检），实测输出：

```
工具数: 22 与名单一致: true
三键不全的工具: 0
key=true: 0
url=true: 1
headers!=false: 1
hasExternalToolConfig=true: 1
全关形态: 21
非全关细节: [["weatherCurrent",{"key":false,"url":true,"headers":"optional"}]]
EXIT=0
```

红→绿实证（临时把 `timeNowTool.config` 改成 `{url: false, headers: false}` 再还原）：

```
Error: 工具 builder 的 config 声明不合规：timeNow: 缺少 key
EXIT=1
```

还原后复跑探针 EXIT=0。`yarn pi:config-check` 与 `yarn test` 未由用户手动触发，按反虚假报备规则不计入验收证据。
