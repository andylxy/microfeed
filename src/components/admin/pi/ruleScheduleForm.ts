/**
 * Pi 提醒表单 ↔ `schedule_spec` 的互转（纯 UI 层，不进 shared）。
 *
 * 为什么单开一个文件：表单状态是「用户看得懂的五个字段」（重复方式 / 时间 /
 * 周几 / 几号 / 间隔），而 `schedule_spec` 是一行紧凑文本。两者的映射只在
 * 表单里用，放在组件里会把 CRUD 逻辑淹掉。
 *
 * 解析一律走 `@/shared/PiSchedule` 的 `parseSchedule`（与 cron 同一份实现），
 * 不在前端另写一套正则 —— 否则「预览说 09:00、实际 10:00」只是时间问题。
 */

import type {
  PiCompletionCriteria,
  PiRuleKind,
  PiTaskPriority,
  PiTaskTemplate,
  PiTaskTemplatePeriod,
} from "@/shared/Pi";
import {formatWeekdays, parseSchedule} from "@/shared/PiSchedule";
import {pad2} from "@/shared/StringUtils";

export type RuleRepeat = "once" | "daily" | "weekly" | "monthly" | "every";

export const RULE_REPEATS: RuleRepeat[] = ["once", "daily", "weekly", "monthly", "every"];

/** 执行器目标来源（ADR-0090 D3）：认领已有任务 / 按模板建任务。 */
export type RuleTargetMode = "claim" | "template";

export interface RuleFormState {
  kind: PiRuleKind;
  name: string;
  message: string;
  timezone: string;
  repeat: RuleRepeat;
  /** `HH:MM`（规则时区下的本地时间）。 */
  time: string;
  /** `datetime-local` 控件的值（浏览器本地时间，不带时区）。 */
  dateTime: string;
  weekdays: number[];
  dayOfMonth: number;
  everyMinutes: number;
  /** 执行器规则认领的目标任务 id（ADR-0089）；仅 targetMode=claim 时有效。 */
  linkedTaskId: string;
  /** 执行器目标来源（ADR-0090 D3）；非执行器规则忽略。 */
  targetMode: RuleTargetMode;
  /** 执行器完成判据（ADR-0090 D1）；非执行器规则忽略。 */
  completionCriteriaType: PiCompletionCriteria["type"];
  /** 模板模式：任务标题（支持 `{{date}}` 占位）。 */
  templateTitle: string;
  templateDescription: string;
  templatePriority: PiTaskPriority;
  templateProjectKey: string;
  /** 字符串保存：input[type=number] 的空值就是「不设截止」，用 `""` 表达比 `NaN` 干净。 */
  templateDueInDays: string;
  templatePeriod: PiTaskTemplatePeriod;
  /** G4：模板必须显式表态，所以这里没有「未选」态，缺省 false（安全默认）。 */
  templateAutoCompletable: boolean;
}

/** `datetime-local` 值（浏览器本地时间）→ 该时刻的 ISO8601。 */
export function localInputToIso(value: string): string | null {
  if (value === "") return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** ISO8601 → `datetime-local` 值（浏览器本地时间，`YYYY-MM-DDTHH:MM`）。 */
export function isoToLocalInput(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 新建表单的初值：每天 09:00，与既有默认 spec 一致。 */
export function defaultFormState(): RuleFormState {
  return {
    kind: "reminder",
    name: "",
    message: "",
    timezone: "Asia/Shanghai",
    repeat: "daily",
    time: "09:00",
    dateTime: isoToLocalInput(new Date(Date.now() + 60 * 60_000).toISOString()),
    weekdays: [1],
    dayOfMonth: 1,
    everyMinutes: 60,
    linkedTaskId: "",
    targetMode: "claim",
    completionCriteriaType: "duePassed",
    templateTitle: "",
    templateDescription: "",
    templatePriority: "low",
    templateProjectKey: "",
    templateDueInDays: "",
    templatePeriod: "daily",
    templateAutoCompletable: false,
  };
}

/** 既有规则 → 表单初值；spec 无法解析时回落成「每天 09:00」。 */
export function formStateFromRule(rule: {
  kind: PiRuleKind; name: string; message: string; scheduleSpec: string; timezone: string;
  linkedTaskId?: string | null;
  taskTemplate?: PiTaskTemplate | null;
  completionCriteria?: PiCompletionCriteria | null;
}): RuleFormState {
  const base = defaultFormState();
  const parsed = parseSchedule(rule.scheduleSpec);
  const template = rule.taskTemplate ?? null;
  const state: RuleFormState = {
    ...base,
    kind: rule.kind,
    name: rule.name,
    message: rule.message,
    timezone: rule.timezone,
    linkedTaskId: rule.linkedTaskId ?? "",
    // 有模板就是 template 模式；老规则只有 linkedTaskId，回填成 claim（不逼迫用户重配）。
    targetMode: template !== null ? "template" : "claim",
    // 执行器只接受可机检判据（后端 schema 会拒 manual）：历史 manual 规则在表单里归一到
    // duePassed，保存时即完成纠正；不归一的话下拉选不到该项、提交也过不了校验。
    completionCriteriaType: rule.completionCriteria?.type === undefined
      || rule.completionCriteria.type === "manual"
      ? "duePassed"
      : rule.completionCriteria.type,
    templateTitle: template?.title ?? "",
    templateDescription: template?.description ?? "",
    templatePriority: template?.priority ?? "low",
    templateProjectKey: template?.projectKey ?? "",
    templateDueInDays: template?.dueInDays === undefined ? "" : String(template.dueInDays),
    templatePeriod: template?.period ?? "daily",
    templateAutoCompletable: template?.autoCompletable ?? false,
  };
  if (!parsed) return state;
  if (parsed.kind === "once") {
    return {...state, repeat: "once", dateTime: isoToLocalInput(parsed.at)};
  }
  if (parsed.kind === "every") {
    return {...state, repeat: "every", everyMinutes: parsed.minutes};
  }
  const time = `${pad2(parsed.hour)}:${pad2(parsed.minute)}`;
  if (parsed.kind === "daily") return {...state, repeat: "daily", time};
  if (parsed.kind === "weekly") {
    return {...state, repeat: "weekly", time, weekdays: parsed.weekdays};
  }
  return {...state, repeat: "monthly", time, dayOfMonth: parsed.dayOfMonth};
}

/** 表单 → `schedule_spec`；一次性未选时间返回 null（调用方禁用保存按钮）。 */
export function formStateToSpec(state: RuleFormState): string | null {
  const [hour = "00", minute = "00"] = state.time.split(":");
  if (state.repeat === "once") {
    const iso = localInputToIso(state.dateTime);
    return iso === null ? null : `once:${iso}`;
  }
  if (state.repeat === "every") {
    const minutes = Math.trunc(state.everyMinutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) return null;
    return `every:${minutes}`;
  }
  if (state.repeat === "daily") return `daily:${hour}:${minute}`;
  if (state.repeat === "weekly") {
    if (state.weekdays.length === 0) return null;
    return `weekly:${formatWeekdays(state.weekdays)}:${hour}:${minute}`;
  }
  const day = Math.trunc(state.dayOfMonth);
  if (!Number.isFinite(day) || day < 1 || day > 31) return null;
  return `monthly:${day}:${hour}:${minute}`;
}
