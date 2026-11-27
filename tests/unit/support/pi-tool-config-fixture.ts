/**
 * Pi 工具/密钥相关测试共用的 KEK 替身与配置清单还原夹具。
 *
 * `PiToolContext` 自 ADR-0103 起带 `env`（工具 execute 解密外部配置要用 KEK），
 * `installPiTools` 也收同一个 env。四份测试各自写一遍 `{UPLOAD_SIGNING_KEY: "…"}`
 * 会在换键名时一起改漏，故收在这里。
 *
 * `PI_TOOL_CONFIG_REQUIREMENTS` 是模块级单例：门控用例需要临时改某个工具的声明
 * （例如给 weatherCurrent 加 key 需求），改完必须还原，否则污染同文件后续用例。
 * ADR-0105 起该对象从 builder 的 `.config` 派生，但仍是普通对象——用例直接改
 * `PI_TOOL_CONFIG_REQUIREMENTS[name]` 即可驱动门控，还原靠本夹具逐键写回。
 * 注意：这只改运行时派生表，不改工具源码；门禁 008 读源码不受影响。
 */

import {afterEach} from "vitest";

import type {ProviderKeyEnv} from "@/server/pi/key-crypto";
import {PI_TOOL_CONFIG_REQUIREMENTS} from "@/server/pi/tools/registry";

/** 测试用 KEK：与真实 `UPLOAD_SIGNING_KEY` 无关，只要求加解密两侧一致。 */
export const TEST_UPLOAD_SIGNING_KEY = "test-upload-signing-key";

/** 带 KEK 的 env 替身（`ProviderKeyEnv` 只用到这一个绑定）。 */
export function testProviderKeyEnv(): ProviderKeyEnv {
  return {UPLOAD_SIGNING_KEY: TEST_UPLOAD_SIGNING_KEY};
}

/**
 * 注册 `afterEach` 把配置清单还原成首次 import 时的形状。
 *
 * **由测试文件在自己顶层调用**（`restoreToolConfigAfterEach()`），本模块顶层不直接注册：
 * 本文件是被 import 的共享夹具，模块顶层调 `afterEach` 等于在「import 阶段」注册钩子，
 * 那时候用例文件自己的 suite 还没建好，行为取决于运行器实现（不同 pool/版本会直接抛
 * `Vitest failed to find the current suite`，让整个文件 0 用例）。把注册动作交给测试文件，
 * 钩子就落在它自己的收集上下文里，与仓库内其他测试「钩子写在使用处」的写法一致。
 *
 * 清单是 `Record<PiToolName, …>`（每个工具必占一行、不能 delete），复位靠逐键写回原值；
 * 快照与写回都用 `{...requirement}` 各拷一份，避免用例就地改内层字段时快照被一起改掉。
 */
const requirementsSnapshot = Object.fromEntries(
  Object.entries(PI_TOOL_CONFIG_REQUIREMENTS).map(([name, requirement]) => [name, {...requirement}]),
);

export function restoreToolConfigAfterEach(): void {
  afterEach(() => {
    Object.assign(
      PI_TOOL_CONFIG_REQUIREMENTS,
      Object.fromEntries(
        Object.entries(requirementsSnapshot).map(([name, requirement]) => [name, {...requirement}]),
      ),
    );
  });
}
