/**
 * 执行记录的展示映射：状态 → 徽章色调 / 文案键。
 *
 * 规则列表底部「最近执行」与单规则历史弹窗都要渲染同一个 `PiRuleRun.status`，
 * 两处共用这一份表，避免状态新增时只改一边（漏改表现是徽章显示原键名）。
 */

import type {BadgeTone} from "@/components/ui/badge";
import type {PiRuleRun} from "@/shared/Pi";

export const RUN_TONE: Record<PiRuleRun["status"], BadgeTone> = {
  running: "accent",
  ok: "success",
  failed: "danger",
};

/** 全部由 i18n 提供，禁止渲染原始枚举。 */
export const RUN_LABELS: Record<PiRuleRun["status"], string> = {
  running: "pi.rules.runRunning",
  ok: "pi.rules.runOk",
  failed: "pi.rules.runFailed",
};
