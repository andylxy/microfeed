/**
 * Pi 助手工具层 barrel（ADR-0077 D3 / ADR-0089）。
 *
 * 工具实现按「每工具一文件」拆分到 `tools/` 子目录（2026-11-25）：
 * `catalog/` 7 + `memory/` 7 + `task/` 5 + `proposal/` 2 + `time/now.ts` 1 + `weather/current.ts` 1 = 23 个工具文件，
 * `shared.ts` 放共享辅助 + `PiToolContext`，`registry.ts` 放两份名单 + SYSTEM_PROMPT + 装配器。
 *
 * 本文件只做 re-export，保持调用方 import 路径不变。全仓 3 个调用点：
 * `PiAssistant.ts`（installPiTools）/ `providers.ts`（executorToolset）/ `pi-tools-registry.test.ts`。
 */

export type {PiToolContext} from "./tools/shared";
export {
  PI_TOOL_EXTENSION,
  PI_TOOL_NAMES,
  PI_EXECUTOR_TOOL_NAMES,
  installPiTools,
  executorToolset,
} from "./tools/registry";
