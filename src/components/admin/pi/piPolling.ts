/**
 * Pi 对话轮询的停表裁决纯逻辑（从 PiChatTab 抽出，便于单测）。
 *
 * 原实现在「状态空闲」或「任意异常」时直接停表。提交后 transcript 落盘晚于
 * D1 回执的窗口内会命中瞬时空闲 / 409，轮询一停，回复就只有刷新才出现。
 * 这里把裁决集中到一处：生成中绝不停；空闲后还要看宽限窗与新回复是否落盘。
 */

export interface PollDecision {
  /** 当前时间戳（epoch ms），由调用方注入，便于测试。 */
  now: number;
  /** 提交后宽限窗截止时间戳；0 表示没有提交在途。 */
  pollUntil: number;
  /** pi.live.run 是否存在：生成中。 */
  busy: boolean;
  /** harness.pending() 里未决操作数。 */
  pendingCount: number;
  /** 本轮提交后 transcript 里 assistant 条目数是否增长。 */
  replyLanded: boolean;
}

/**
 * 是否停表。
 *
 * - 生成中（busy 或有 pending）：永远继续，不看宽限窗。
 * - 空闲且新回复已落盘：立即停（回复已经拿到，无需再拉）。
 * - 空闲但回复未落盘：等宽限窗到期再停，避免提交瞬态把轮询掐断。
 */
export function shouldStopPolling(decision: PollDecision): boolean {
  if (decision.busy || decision.pendingCount > 0) return false;
  return decision.now >= decision.pollUntil || decision.replyLanded;
}

/** 409 是否还要静默续轮询：宽限窗内是 DO transcript 未写完的瞬态，超窗才提示并停。 */
export function shouldStopOnTranscriptMissing(now: number, pollUntil: number): boolean {
  return now >= pollUntil;
}
