/**
 * 独立「Pi 助手」模块（ADR-0077）的服务端 D1 端口。
 *
 * 镜像 `ZhongYaoDb` / `MingCiDb` 的形态：只暴露 `prepare`，让 unit 测试用假
 * 实现注入，不绑定真 D1。store 层是纯读写，不 import env。
 */

// 只 re-export 已落地的视图类型；审计/特例（T05）、provider（T06）的类型随各自
// 切片加入，避免引用未定义符号。
import type {
  PiAgentState,
  PiBoard,
  PiEntry,
  PiFact,
  PiFactReview,
  PiNote,
  PiRule,
  PiRuleRun,
  PiSessionAdmin,
  PiSessionInput,
  PiSubmitReceipt,
  PiTask,
} from "@/shared/Pi";

export type {
  PiAgentState,
  PiBoard,
  PiEntry,
  PiFact,
  PiFactReview,
  PiNote,
  PiRule,
  PiRuleRun,
  PiSessionAdmin,
  PiSessionInput,
  PiSubmitReceipt,
  PiTask,
};

export interface PiDbRunResult {
  success: boolean;
  /** D1 的 changes 计数；纠错/退役要判「0 行 = 已处理」，不能用 success 代替。 */
  meta?: {changes?: number};
}

export interface PiDbAllResult {
  results: Record<string, unknown>[];
}

export interface PiDbPreparedStatement {
  bind(...values: unknown[]): PiDbPreparedStatement;
  run(): Promise<PiDbRunResult>;
  all(): Promise<PiDbAllResult>;
  first(): Promise<Record<string, unknown> | null>;
}

export interface PiDb {
  prepare(query: string): PiDbPreparedStatement;
  /** 原子批：纠错「新建 + 退役旧行」必须同批提交，禁分两次 run。 */
  batch(statements: PiDbPreparedStatement[]): Promise<PiDbRunResult[]>;
}
