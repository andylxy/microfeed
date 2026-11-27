# Pi 工具 key 一次解密注入 context + 声明内聚到工具文件

- **状态**：📋 规划中
- **日期**：2026-11-27
- **关联**：[ADR-0105](../novel-cms/adr/0105-pi-tool-key-single-decrypt-context.md)

## 目标

用户拍板方案 A：消除 key 的两次解密，装配时解密一次、明文注入工具 context；把 `fooTool: {key: true}` 声明从 `registry.ts` 的外围清单移到工具文件本身，使清单变为派生值——只有工具存在时才有声明。

## 落点与分层约束

- 层级：`src/server/pi/tools/`（装配 + 工具 context + 各工具文件）、`scripts/`（门禁）、`docs/pi/`（模板）
- **是否新增模块**：否（在现有 `tools/` 与门禁脚本内改造，不建新目录）
- 分层约束：server 层只读 D1 / env，不碰 client；工具文件只依赖 `tools/shared.ts` + `@/shared/*` + npm 包，工具之间禁互相 import。
- 上游隔离：`defineTool` 来自 `agents/harness/pi`（上游包），不改包源码，用 builder 静态属性绕开「无自定义字段」限制。
- **D1 查询**：本次不改 schema、不改查询路径 → D1 变更 **0 条**；`resolveToolConfigs` 仍走主键点查（`d1scan:ignore`），装配读 22 行仍为 0 全表扫描。

## 查重与扩展点

- 既有实现：`PI_TOOL_CONFIG_REQUIREMENTS`（`registry.ts:117`）、`PiToolContext`（`shared.ts:41`）、装配门控 `resolveToolConfigs`（`registry.ts:357`）、门禁 `check-pi-tool-config.ts`
- 对应扩展点：改装配逻辑 + 改 context 类型 + 22 工具文件加声明 + 改门禁规则 + 改模板骨架
- 加页面 ≠ 加权限码：本次不涉及页面与权限码（0 个新权限码、0 个新页面）

## 影响面（36 文件，精确数：4 + 23 + 3 + 5 + 1）

### 第一组：核心装配（4 文件）
- `src/server/pi/tools/shared.ts`：`PiToolContext` 加 `readonly resolvedKeys: Readonly<Partial<Record<PiToolName, string>>>`（键=工具名，值=明文；缺失返 `undefined`，execute 必须 fast-fail）
- `src/server/pi/tools/registry.ts`：①`resolveToolConfigs` 解密一次、按恒等式 `|resolvedKeys| = K − B − D` 注入；②`PI_TOOL_CONFIG_REQUIREMENTS` 从**对话 22 builder** 的 `.config` 派生（排除 `writeTaskUpdate`）；③新增 `assertEveryBuilderHasConfig()`（22 次检查）；④`installPiTools` 注入 context
- `src/server/pi/agent-preset-handlers.ts`：`needsKey` 读派生表（只影响列表展示 `:208`；写端点 0 处读 requirements，保持 22/22 全放行）
- `src/server/pi/tools.ts`（barrel）：若 builder 导出形态变化，同步 re-export

### 第二组：23 个 builder 文件，其中 22 个改（+1 不参与）
- `tools/<分类>/<工具>.ts` **22 个对话 builder** 各加 1 行 `xxxTool.config = {}`（当前 0 声明 key，故 22 个全 `{}`）
- `tools/task/write-task-update.ts`（第 23 个，执行器专用）**不改**——不参与派生，否则派生表 23 行、PITOOLCFG-002 报 1 条、自检抛「多余登记 [writeTaskUpdate]」
- 将来哪个工具接付费 API 才把 `key` 改成 `true`（完整形状 `{key: true, url: false, headers: false}`，三属性必填见 ADR-0106）并从 `ctx.resolvedKeys[TOOL_NAME]` 取明文（仅对话独占工具，见 ADR D5）

### 第三组：门禁与模板（3 文件）
- `scripts/check-pi-tool-config.ts`：001/002 校验派生表 ↔ 工具集（等价交叉校验 builder 表与名单，非恒真）；新增 008 验 22 builder 各有代码行形态的 `.config`；004 key 类改为「滤整行注释后按行匹配 `resolvedKeys[`」（一处覆盖 `ctx`/`context`/解构 3 种形态）；006 模板加 `.config` + `resolvedKeys` 示例；007 验 `.config` + `resolvedKeys` 消费
- `docs/pi/pi-tool-template.md`：三段骨架的「带外部配置」段加 `.config` 声明与 `resolvedKeys` 消费
- `scripts/gate-subset.ts`：修提示文案（清单改为派生）

### 第四组：测试（5 文件）
- `tests/unit/pi-tool-config.test.ts`、`pi-tool-key.test.ts`、`pi-tool-config-spec.test.ts`、`pi-tool-config-ui.test.ts`、`pi-tools-registry.test.ts`
- 需改断言点 **10 处**：`pi-tool-key.test.ts` 6 处（:85/:102/:114/:129/:140/:153）、`pi-tool-config.test.ts` 3 处（:179/:326/:336）、`pi-tool-config-spec.test.ts` 1 处（:79 字面量）
- 夹具 `tests/unit/support/pi-tool-config-fixture.ts` 改 2 处（临时改 builder `.config` + 重算派生表，afterEach 还原）
- `PiToolContext` 字面量补字段 **3 处**：`registry.ts:433,510`、`pi-tools-registry.test.ts:68,113`（同文件 2 处）
- 合计改造点 **15 处**，新增用例 ≥10（见验证计划）

### ADR 联动（1 文件）
- ADR-0104 D1/D2 标注 Superseded（声明真源改为工具自身 + 派生），保留历史供追溯

## 上游隔离

- 新逻辑放现有文件 + builder 属性，不改上游包
- 架构决策已写 ADR-0105（本 plan 引用它）

## 任务列表（有序，含依赖，已按审查修正依赖图）

1. **T0** 定义 `BuilderWithConfig` 类型（`config` 为必需的 `PiToolConfigRequirement`），文件 `tools/shared.ts`；**无依赖**——T2 的 `.config` 挂接依赖此类型，不依赖 `resolvedKeys`
2. **T1** shared.ts 加 `resolvedKeys` 字段 + 补 3 处 `PiToolContext` 字面量（依赖 T0；`piToolMeta` 的 dummy context 用 `{}`，22 builder 中 0 个在定义期读 context，异常概率 0）
3. **T2** 22 个对话 builder 各挂 `.config = {}`，`writeTaskUpdate` 不挂（依赖 T0）
4. **T3** registry.ts：派生表 + `assertEveryBuilderHasConfig()`（22 次检查），断言 `Object.keys(derived).join() === PI_TOOL_NAMES.join()`（未排序，22/22）（依赖 T2）
5. **T4** registry.ts：`resolveToolConfigs` 解密一次、按 `K−B−D` 注入 `resolvedKeys`、缺失 fast-fail（依赖 T1/T3）
6. **T5** agent-preset-handlers.ts / tools.ts 适配派生表；写端点保持 22/22 全放行、0 处读 requirements（依赖 T3）
7. **T6** 门禁脚本：001/002 改派生表、新增 008 builder `.config`、004 改 `resolvedKeys` 三分形正则、006/007 同步（依赖 T3/T4/T5）
8. **T7** 模板骨架改示例（依赖 T4）
9. **T8** 改 15 处断言/夹具 + 新增 ≥10 用例（依赖 T3/T4/T6）
10. **T9** ADR-0104 标 Superseded、featureList 回写状态（依赖全部）

## 验证计划（量化，测试只写不跑）

**只读自验探针**（写进代码注释或本 plan）：
- 派生表键数 == 22 且 `join()` 顺序 == `PI_TOOL_NAMES.join()`（22/22）
- 22 个 builder 各含 `.config`（22/22，0 漏挂）
- `resolvedKeys` 键数 == `K − B − D`（当前 K=0/B=0/D=0 → 0）

**新增用例 9 个**（当前 0 工具声明 key，必须靠夹具临时声明验证；用例 1–9 全部落在
`tests/unit/pi-tool-key-resolved.test.ts`，`it(` 实数 9）：

1. 派生表 22/22 且顺序 == `PI_TOOL_NAMES`
2. 1 key 工具好密文 → resolvedKeys 1 键且值 == 明文
3. 1 key 工具无密文 → 0 键 + 进 `unusable`（注册结果由装配层过滤，本 seam 不断言注册数）
4. 1 key 工具坏密文 → 0 键 + 进 `unusable`
5. 禁用位不影响门控取值（D 由装配层剔除；本 seam 断言「门控不读禁用位」）
6. key 轮换 A→B 后新装配 → 值 B
7. 未声明 key 工具写 key → `key` 为 undefined 且 resolvedKeys 0 键
8. 2 key 工具 1 好 1 坏 → 1 键
9. key 好但 headers `required` 缺 → 0 键（幽灵键回归）

原计划的另 2 条（004 红/绿、漏挂 `.config`）属门禁静态检查，由下面「门禁红→绿实证」承担，
不在 vitest 里重复——门禁脚本自己会 `process.exit`，不能在单测进程内跑。

**注册数断言的口径**：seam `resolveToolConfigs` 只返回 `{unusable, resolvedKeys}`，不返回
registry 实例；「注册 21 个工具」需要构造 `Registry` 才能断言，本轮不做（用例 3/4/8 改为断言
`unusable` 集合），装配层过滤由 `isRegistered` 单一判定 + 恒等式断言保证。

**门禁红→绿实证**（用户手动触发时做，期望退出码写死）：
- 临时给 1 个 builder 挂 `{key:true}` 但不加消费 → `yarn pi:config-check` **exit 1**（004 报 1 条）
- 补 `ctx.resolvedKeys[TOOL_NAME]` → **exit 0**
- 临时删 1 个 builder 的 `.config` → **exit 1**（008 报 1 条）；还原 → **exit 0**
- 用户手动触发 `.microfeed-gate-subset` 升级 agent 自验（7 项 PASS 基线）

## 完成记录（代码已实现，状态待门禁复核）

- 实际改动文件：`git status --short` 实测 33 个已跟踪文件（+382/−80）+ 4 个新文件（ADR-0105、本 plan、2 个测试）= **37 个**；排除 `.workbuddy/memory/**`（按红线不入库）→ **36 个入库文件**，与 ADR-0105 代价段一致。
- 证据（当前持有的）：
  - **只读装载探针**（2026-11-27，重构后复跑）：`PI_TOOL_NAMES` 22、派生表 22/22、`Object.keys().join()` 顺序一致、weather 声明 `{url:true,headers:"optional"}`、声明 key 数 0、`piToolMeta()` 22 且顺序与 `PI_TOOL_NAMES` 一致
  - **门禁真实输出**：**缺**——用户尚未手动触发 `.microfeed-gate-subset`（红线：门禁只由用户手动触发，agent 不自跑）
  - commit hash：**无**（未提交 git）
- 结果：9 张工单的代码实现完成；第二轮双轴审查发现的 6 条真缺陷（幽灵键、恒等式无断言、门禁 004/008 判定过松、测试未导入符号、测试断言已删字面量）已全部修复，明细见 ADR-0105「代码实现后的第二轮双轴审查」。**不标 ✅**——按反虚假报备，缺门禁真实输出。
- 遗留：①用户手动触发门禁升级自验；②真实 key 工具接入前，`resolvedKeys` 的 execute 消费只有模板示例、无生产工具验证

> ⚠️ 状态标 ✅ 前证据必须有真实内容；否则 `/process-log-audit` 抽查打回。
