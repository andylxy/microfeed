/**
 * Pi 助手 · 自动化 tab（ADR-0077 T04）：规则 CRUD + 立即执行 + 执行历史 + 通知中心入口。
 *
 * 参照 talorys `AutomationsPage` 的信息结构：
 * - 顶部「即将触发」横向卡片
 * - 启用 / 暂停两组列表，行内：kind 徽章 · 人类可读的调度描述 · 下次触发相对时间
 * - 底部最近执行流水 + 全部/成功/失败筛选
 * - 新建/编辑弹窗：三张 kind 卡片 → Repeat 下拉 → 周几 chips + 快捷组 → 时间/日期/间隔
 *   → 未来 3 次运行实时预览 → 保存
 *
 * 与 talorys 的刻意差异（各有量化理由，见方案 D06/D15）：
 * - 删除是二次确认弹窗（talorys 直接删），因为删除会连带清掉该规则的执行记录与通知。
 * - `monthly` 选 29/30/31 时给提示：这些日子在部分月份不存在，那些月份整月跳过。
 */

import {useCallback, useEffect, useMemo, useState} from "react";

import {
  AlarmClock, Bell, Bot, Check, History, ListChecks, Pencil, Play, Plus, Trash2,
} from "lucide-react";

import {formatAdminDateTime, formatAdminDbDateTime} from "@/client/admin-date-format";
import {toInstant} from "@/shared/DateTime";
import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import AdminSwitch from "@/components/admin/shared/AdminSwitch";
import {Badge, type BadgeTone} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {PageHeader} from "@/components/ui/page-header";
import {Textarea} from "@/components/ui/textarea";
import {ADMIN_URLS, pad2} from "@/shared/StringUtils";
import type {
  PiCompletionCriteria,
  PiRule,
  PiRuleKind,
  PiRuleRun,
  PiTask,
  PiTaskPriority,
  PiTaskTemplatePeriod,
} from "@/shared/Pi";
import {
  PI_NOTIFICATION_HIGH_FREQUENCY_MINUTES,
  PI_TASK_PRIORITIES,
  PI_TASK_TEMPLATE_PERIODS,
} from "@/shared/Pi";
import {PI_SCHEDULE_WEEKDAY_PRESETS, nextRuns, parseSchedule} from "@/shared/PiSchedule";
import PiRuleHistoryDialog from "./PiRuleHistoryDialog";
import {RUN_LABELS, RUN_TONE} from "./ruleRunDisplay";
import {
  RULE_REPEATS,
  defaultFormState,
  formStateFromRule,
  formStateToSpec,
  type RuleFormState,
  type RuleRepeat,
} from "./ruleScheduleForm";

interface RulesResponse {
  entries: PiRule[];
}

interface RunsResponse {
  entries: PiRuleRun[];
  hasMore: boolean;
}

/** 执行器关联任务下拉的数据源（复用任务列表接口，只取未完成任务）。 */
interface TasksResponse {
  entries: PiTask[];
}

const KIND_LABELS: Record<PiRuleKind, string> = {
  reminder: "pi.rules.kindReminder",
  digest: "pi.rules.kindDigest",
  agent_prompt: "pi.rules.kindAgentPrompt",
  executor: "pi.rules.kindExecutor",
};

const KIND_HINTS: Record<PiRuleKind, string> = {
  reminder: "pi.rules.kindReminderHint",
  digest: "pi.rules.kindDigestHint",
  agent_prompt: "pi.rules.kindAgentPromptHint",
  executor: "pi.rules.kindExecutorHint",
};

const KIND_TONE: Record<PiRuleKind, BadgeTone> = {
  reminder: "accent",
  digest: "success",
  agent_prompt: "warning",
  executor: "neutral",
};

const KIND_ICON: Record<PiRuleKind, typeof Bell> = {
  reminder: Bell,
  digest: ListChecks,
  agent_prompt: Bot,
  executor: Check,
};

const REPEAT_LABELS: Record<RuleRepeat, string> = {
  once: "pi.rules.repeatOnce",
  daily: "pi.rules.repeatDaily",
  weekly: "pi.rules.repeatWeekly",
  monthly: "pi.rules.repeatMonthly",
  every: "pi.rules.repeatEvery",
};

/** 任务模板的周期语义（ADR-0090 D3）：决定幂等键粒度，同周期只建一条任务。 */
const TEMPLATE_PERIOD_LABELS: Record<PiTaskTemplatePeriod, string> = {
  once: "pi.rules.periodOnce",
  daily: "pi.rules.periodDaily",
  weekly: "pi.rules.periodWeekly",
  monthly: "pi.rules.periodMonthly",
};

const PRIORITY_LABELS: Record<PiTaskPriority, string> = {
  low: "pi.tasks.priorityLow",
  medium: "pi.tasks.priorityMedium",
  high: "pi.tasks.priorityHigh",
  urgent: "pi.tasks.priorityUrgent",
};

/** 判据三态（ADR-0090 D1）：全是确定性判据，没有「AI 自评」这一档。manual 只剩历史规则会用。 */
const CRITERIA_LABELS: Record<PiCompletionCriteria["type"], string> = {
  manual: "pi.rules.criteriaManual",
  duePassed: "pi.rules.criteriaDuePassed",
  checklistComplete: "pi.rules.criteriaChecklist",
};

const CRITERIA_HINTS: Record<PiCompletionCriteria["type"], string> = {
  manual: "pi.rules.criteriaManualHint",
  duePassed: "pi.rules.criteriaDuePassedHint",
  checklistComplete: "pi.rules.criteriaChecklistHint",
};

const WEEKDAY_LABELS = [
  "pi.rules.weekday0",
  "pi.rules.weekday1",
  "pi.rules.weekday2",
  "pi.rules.weekday3",
  "pi.rules.weekday4",
  "pi.rules.weekday5",
  "pi.rules.weekday6",
];

/** 周几文案键；`parseSchedule` 只产出 0~6，越界回落周日以满足定长查表。 */
function weekdayKey(day: number): string {
  return WEEKDAY_LABELS[day] ?? "pi.rules.weekday0";
}

/** 快捷组的文案键（显式枚举，禁止用模板字符串拼键名——拼错不会报错，只会静默显示原键）。 */
const PRESET_LABELS: Record<string, string> = {
  workdays: "pi.rules.presetWorkdays",
  weekend: "pi.rules.presetWeekend",
  everyday: "pi.rules.presetEveryday",
};

/** 最近执行筛选文案（参照 talorys 的 All/Failed/Skipped，本模块只有 ok/failed 两态）。 */
const RUN_FILTER_LABELS: Record<"all" | "ok" | "failed", string> = {
  all: "pi.ui.filterAll",
  ok: "pi.rules.runOk",
  failed: "pi.rules.runFailed",
};

/** 后端时间串（`T19` 或 ISO，都是 UTC）→ Date；解析失败返回 null。 */
function parseDbTime(value: string | null): Date | null {
  const instant = toInstant(value);
  return instant === null ? null : new Date(instant);
}

/** 后端时间串 → 浏览器本地时间；空值显示破折号。 */
function formatLocal(value: string | null): string {
  return formatAdminDbDateTime(value) || "—";
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 相对时间：「3 小时 26 分钟后」；已过期返回「即将」。 */
function relativeText(target: Date, now: Date, t: Translate): string {
  const diffMinutes = Math.round((target.getTime() - now.getTime()) / 60_000);
  if (diffMinutes <= 0) return t("pi.rules.dueNow");
  if (diffMinutes < 60) return t("pi.rules.inMinutes", {count: diffMinutes});
  const hours = Math.floor(diffMinutes / 60);
  const minutes = diffMinutes % 60;
  if (hours < 24) {
    return minutes === 0
      ? t("pi.rules.inHours", {count: hours})
      : t("pi.rules.inHoursMinutes", {count: hours, minutes});
  }
  return t("pi.rules.inDays", {count: Math.floor(hours / 24)});
}

/** spec → 人类可读描述（列表行用）；spec 非法时原样显示，便于排错。 */
function describeSchedule(spec: string, t: Translate): string {
  const schedule = parseSchedule(spec);
  if (!schedule) return spec;
  if (schedule.kind === "every") return t("pi.rules.scheduleEvery", {count: schedule.minutes});
  if (schedule.kind === "once") {
    return t("pi.rules.scheduleOnce", {time: formatLocal(schedule.at)});
  }
  const time = `${pad2(schedule.hour)}:${pad2(schedule.minute)}`;
  if (schedule.kind === "daily") return t("pi.rules.scheduleDaily", {time});
  if (schedule.kind === "weekly") {
    const days = schedule.weekdays.map((day) => t(weekdayKey(day))).join(" ");
    return t("pi.rules.scheduleWeekly", {days, time});
  }
  return t("pi.rules.scheduleMonthly", {day: schedule.dayOfMonth, time});
}

export function PiRuleTab() {
  const {t} = useTranslation();
  const [rules, setRules] = useState<PiRule[]>([]);
  const [runs, setRuns] = useState<PiRuleRun[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<RuleFormState>(defaultFormState);
  /** 空 = 新建；非空 = 编辑该提醒。 */
  const [editingId, setEditingId] = useState("");
  /** 待二次确认删除的规则（删除会连带清执行记录与通知）。 */
  const [deleting, setDeleting] = useState<PiRule | null>(null);
  /** 执行历史弹窗的目标规则。 */
  const [historyRule, setHistoryRule] = useState<PiRule | null>(null);
  /** 最近执行筛选，参照 talorys Automations 的 RunFilterTabs。 */
  type RunFilter = "all" | "ok" | "failed";
  const [runFilter, setRunFilter] = useState<RunFilter>("all");
  /** 执行器关联任务下拉的候选（打开弹窗且 kind=executor 时按需拉一次未完成任务）。 */
  const [taskOptions, setTaskOptions] = useState<PiTask[]>([]);

  const load = useCallback(async () => {
    try {
      const [rulesRes, runsRes] = await Promise.all([
        fetch(ADMIN_URLS.ajaxPiRules(), {cache: "no-store"}),
        fetch(ADMIN_URLS.ajaxPiRuleRuns(), {cache: "no-store"}),
      ]);
      if (rulesRes.ok) setRules((await rulesRes.json() as RulesResponse).entries ?? []);
      if (runsRes.ok) setRuns((await runsRes.json() as RunsResponse).entries ?? []);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 执行器规则要选关联任务，弹窗打开且 kind=executor 时拉一次未完成任务做候选。 */
  const loadTaskOptions = useCallback(async () => {
    try {
      const res = await fetch(`${ADMIN_URLS.ajaxPiTasks()}?status=open&limit=200`, {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTaskOptions((await res.json() as TasksResponse).entries ?? []);
    } catch {
      setTaskOptions([]);
    }
  }, []);

  useEffect(() => {
    if (dialogOpen && form.kind === "executor") void loadTaskOptions();
  }, [dialogOpen, form.kind, loadTaskOptions]);

  const openNew = useCallback(() => {
    setEditingId("");
    setForm(defaultFormState());
    setDialogOpen(true);
  }, []);

  const openEdit = useCallback((rule: PiRule) => {
    setEditingId(rule.id);
    // spec 无法被表单表达（历史数据 / 工具直接写入的非法值）时，表单会退回「每天 09:00」。
    // 必须当场告知：否则用户只是改个名字再保存，原 spec 就被悄悄改写成 daily。
    if (parseSchedule(rule.scheduleSpec) === null) {
      showToast(t("pi.rules.scheduleUnrepresentable"), "error");
    }
    setForm(formStateFromRule(rule));
    setDialogOpen(true);
  }, [t]);

  const spec = formStateToSpec(form);
  /** 未来 3 次预览：与后端同一份 `computeNextRun`，不复制算法（SSOT）。 */
  const preview = useMemo(() => {
    if (spec === null) return [];
    return nextRuns(spec, form.timezone, new Date(), 3);
  }, [spec, form.timezone]);

  // 模板模式的必填项：标题非空（后端 schema 也要求 period / autoCompletable，前端各有缺省值兜住）。
  const templateReady = form.kind !== "executor"
    || form.targetMode !== "template"
    || form.templateTitle.trim() !== "";
  const canSave = form.name.trim() !== "" && spec !== null && preview.length > 0 && templateReady;

  /**
   * 高频间隔提示（间隔 < 30 分钟）。
   *
   * 每次成功执行都会写一条通知，`PI_NOTIFICATION_KEEP = 500` 的裁剪每天 00:00 才跑，
   * 所以间隔 1 分钟的规则当天就能堆到 1440 条未读。这里只提示，不拦保存 ——
   * 高频轮询是合法用法，代价（通知中心被刷满）由用户自己权衡。
   */
  const everyMinutes = Math.trunc(form.everyMinutes);
  const everyTooFrequent = form.repeat === "every"
    && Number.isFinite(everyMinutes)
    && everyMinutes >= 1
    && everyMinutes < PI_NOTIFICATION_HIGH_FREQUENCY_MINUTES;
  const everyDailyCount = everyTooFrequent ? Math.floor(1440 / everyMinutes) : 0;

  const saveRule = useCallback(async () => {
    if (!canSave || spec === null) return;
    // 执行器规则额外带目标与完成判据（ADR-0089 / ADR-0090）：
    // - claim 模式：传 linkedTaskId（认领已有任务），显式带 template:null 以便编辑时从模板切回来；
    // - template 模式：传 template（按模板建任务），显式带 linkedTaskId:null 清掉旧绑定。
    // 判据三态由用户选；非执行器规则一项都不传，后端按非执行器落 NULL。
    const dueInDaysText = form.templateDueInDays.trim();
    const templateTitle = form.templateTitle.trim();
    const templatePayload = templateTitle === ""
      ? null
      : {
        title: templateTitle,
        ...(form.templateDescription.trim() === "" ? {} : {description: form.templateDescription.trim()}),
        priority: form.templatePriority,
        ...(form.templateProjectKey.trim() === "" ? {} : {projectKey: form.templateProjectKey.trim()}),
        ...(dueInDaysText === "" ? {} : {dueInDays: Math.trunc(Number(dueInDaysText))}),
        period: form.templatePeriod,
        autoCompletable: form.templateAutoCompletable,
      };
    const useTemplate = form.targetMode === "template";
    const payload = {
      kind: form.kind,
      name: form.name.trim(),
      scheduleSpec: spec,
      message: form.message.trim(),
      timezone: form.timezone,
      ...(form.kind === "executor"
        ? {
          completionCriteria: {type: form.completionCriteriaType},
          linkedTaskId: useTemplate || form.linkedTaskId.trim() === "" ? null : form.linkedTaskId.trim(),
          template: useTemplate ? templatePayload : null,
        }
        : {}),
    };
    try {
      const res = editingId
        ? await fetch(ADMIN_URLS.ajaxPiRule(editingId), {
          method: "PUT",
          headers: {"content-type": "application/json"},
          body: JSON.stringify(payload),
        })
        : await fetch(ADMIN_URLS.ajaxPiRules(), {
          method: "POST",
          headers: {"content-type": "application/json"},
          body: JSON.stringify(payload),
        });
      if (res.status === 400) {
        showToast(t("errors.pi.invalidInput"), "error");
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDialogOpen(false);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [canSave, editingId, form, load, spec, t]);

  const runRule = useCallback(async (id: string) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiRuleRun(id), {method: "POST"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const result = await res.json() as {status?: string; error?: string};
      if (result.status === "skipped") showToast(t("pi.rules.runSkipped"), "error");
      else if (result.status === "failed") showToast(result.error ?? t("pi.rules.runFailed"), "error");
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, t]);

  const removeRule = useCallback(async (id: string) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiRule(id), {method: "DELETE"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDeleting(null);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, t]);

  const toggleRule = useCallback(async (rule: PiRule) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiRule(rule.id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({enabled: !rule.enabled}),
      });
      if (res.status === 400) {
        // 已过期的一次性规则重新打开会 400：它没有下一次可触发。
        showToast(t("pi.rules.enableFailed"), "error");
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, t]);

  const enabled = rules.filter((rule) => rule.enabled);
  const disabled = rules.filter((rule) => !rule.enabled);
  const upcoming = enabled
    .filter((rule) => rule.nextRunAt)
    .sort((a, b) => (a.nextRunAt ?? "").localeCompare(b.nextRunAt ?? ""));
  const now = new Date();

  const renderRule = (rule: PiRule) => {
    const Icon = KIND_ICON[rule.kind];
    const next = parseDbTime(rule.nextRunAt);
    return (
      <li key={rule.id} className="flex flex-wrap items-start gap-3 p-4">
        <div className="rounded-lg bg-primary/10 p-2 text-primary">
          <Icon className="size-4" />
        </div>
        <div className="min-w-0 flex-1 basis-[calc(100%-3.25rem)]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{rule.name}</span>
            <Badge tone={KIND_TONE[rule.kind]}>{t(KIND_LABELS[rule.kind])}</Badge>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{describeSchedule(rule.scheduleSpec, t)}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("pi.rules.nextRun")}: {next ? `${formatLocal(rule.nextRunAt)} · ${relativeText(next, now, t)}` : "—"}
            {" · "}
            {t("pi.rules.runCount")}: {rule.runCount}
          </p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t("pi.rules.run")} onClick={() => void runRule(rule.id)}>
            <Play />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t("pi.rules.history")} onClick={() => setHistoryRule(rule)}>
            <History />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t("pi.rules.edit")} onClick={() => openEdit(rule)}>
            <Pencil />
          </Button>
          <AdminSwitch checked={rule.enabled} onCheckedChange={() => void toggleRule(rule)} />
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t("pi.rules.remove")} onClick={() => setDeleting(rule)}>
            <Trash2 />
          </Button>
        </div>
      </li>
    );
  };

  const visibleRuns = runFilter === "all" ? runs : runs.filter((run) => run.status === runFilter);

  return (
    <div className="flex w-full flex-col gap-6 px-4 py-8 md:px-8">
      {/* 布局偏离记录：原复刻 talorys §89 居中窄栏 mx-auto max-w-3xl，已按用户要求改 w-full 铺满详情页（同 memory 页）。 */}
      <PageHeader
        title={t("pi.rules.title")}
        action={
          <Button type="button" size="sm" onClick={openNew}>
            <Plus /> {t("pi.rules.newRule")}
          </Button>
        }
      />

      {rules.length === 0 ? (
        <EmptyState icon={<AlarmClock />} title={t("pi.rules.empty")} />
      ) : (
        <>
          {upcoming.length > 0 ? (
            <section>
              <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {t("pi.ui.groupUpcoming")}
              </h3>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {upcoming.map((rule) => {
                  const Icon = KIND_ICON[rule.kind];
                  const next = parseDbTime(rule.nextRunAt);
                  return (
                    <div key={rule.id} className="min-w-44 shrink-0 rounded-xl border bg-card px-4 py-3 shadow-xs">
                      <div className="flex items-center gap-2 text-primary">
                        <Icon className="size-4" />
                        <span className="truncate text-sm font-medium">{rule.name}</span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {next ? relativeText(next, now, t) : "—"}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          <section>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {t("pi.ui.groupActive")}
            </h3>
            {enabled.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">{t("pi.rules.empty")}</p>
            ) : (
              <ul className="divide-y divide-border overflow-hidden rounded-[14px] border bg-card shadow-xs">
                {enabled.map(renderRule)}
              </ul>
            )}
          </section>

          {disabled.length > 0 ? (
            <section>
              <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {t("pi.ui.groupPaused")}
              </h3>
              <ul className="divide-y divide-border overflow-hidden rounded-[14px] border bg-card shadow-xs">
                {disabled.map(renderRule)}
              </ul>
            </section>
          ) : null}

          <section>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {t("pi.ui.groupRecentRuns")}
              </h3>
              <div className="flex gap-1 rounded-lg bg-muted p-0.5" role="group" aria-label={t("pi.ui.groupRecentRuns")}>
                {(["all", "ok", "failed"] as RunFilter[]).map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setRunFilter(value)}
                    aria-pressed={runFilter === value}
                    className={`rounded-md px-2 py-0.5 text-xs font-medium ${
                      runFilter === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {t(RUN_FILTER_LABELS[value])}
                  </button>
                ))}
              </div>
            </div>
            {visibleRuns.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">{t("pi.rules.runsEmpty")}</p>
            ) : (
              <div className="divide-y divide-border overflow-hidden rounded-[14px] border bg-card shadow-xs">
                {visibleRuns.map((run) => (
                  <div key={run.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-xs">
                    <Badge tone={RUN_TONE[run.status]}>{t(RUN_LABELS[run.status])}</Badge>
                    <span className="font-medium">{formatLocal(run.startedAt)}</span>
                    {run.result ? (
                      <span className="line-clamp-1 text-muted-foreground">{run.result}</span>
                    ) : null}
                    {run.error ? <span className="text-destructive">{run.error}</span> : null}
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      <AdminDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={editingId ? t("pi.rules.edit") : t("pi.rules.newRule")}
        contentClassName="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-xl lg:max-w-2xl"
      >
        <div className="grid gap-4 p-4">
          {/* 三张 kind 卡片：kind 决定「执行时产出什么」，与调度频率正交。 */}
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("pi.rules.kindLabel")}>
            {(Object.keys(KIND_LABELS) as PiRuleKind[]).map((kind) => {
              const Icon = KIND_ICON[kind];
              const active = form.kind === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setForm((current) => ({
                    ...current,
                    kind,
                    // 执行器没有 manual 判据（后端 schema 会拒）：切过来时把缺省值归一到可机检项。
                    completionCriteriaType: kind === "executor" && current.completionCriteriaType === "manual"
                      ? "duePassed"
                      : current.completionCriteriaType,
                  }))}
                  className={`flex flex-col gap-1 rounded-xl border p-3 text-left transition ${
                    active ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "hover:bg-muted/40"
                  }`}
                >
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <Icon className="size-4 text-primary" />
                    {t(KIND_LABELS[kind])}
                    {active ? <Check className="ml-auto size-3.5 text-primary" /> : null}
                  </span>
                  <span className="text-[11px] leading-4 text-muted-foreground">{t(KIND_HINTS[kind])}</span>
                </button>
              );
            })}
          </div>

          <label className="grid gap-1 text-xs">
            <span className="text-muted-foreground">{t("pi.rules.nameLabel")}</span>
            <Input
              value={form.name}
              onChange={(event) => setForm((current) => ({...current, name: event.target.value}))}
              placeholder={t("pi.rules.namePlaceholder")}
            />
          </label>

          {/* 执行器专属（ADR-0089 / ADR-0090）：目标来源二选一 + 模板字段 + 判据二选一。 */}
          {form.kind === "executor" ? (
            <div className="grid gap-3 rounded-xl border border-input/60 bg-muted/20 p-3">
              <div className="grid gap-1 text-xs">
                <span className="text-muted-foreground">{t("pi.rules.targetModeLabel")}</span>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(["claim", "template"] as const).map((mode) => {
                    const active = form.targetMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setForm((current) => ({...current, targetMode: mode}))}
                        className={`rounded-lg border px-3 py-2 text-left text-xs transition ${
                          active ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "hover:bg-muted/40"
                        }`}
                      >
                        {t(mode === "claim" ? "pi.rules.targetModeClaim" : "pi.rules.targetModeTemplate")}
                      </button>
                    );
                  })}
                </div>
              </div>

              {form.targetMode === "claim" ? (
                <label className="grid gap-1 text-xs">
                  <span className="text-muted-foreground">{t("pi.rules.linkedTaskLabel")}</span>
                  <select
                    value={form.linkedTaskId}
                    onChange={(event) => setForm((current) => ({...current, linkedTaskId: event.target.value}))}
                    className="h-9 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
                  >
                    <option value="">{t("pi.rules.linkedTaskNone")}</option>
                    {taskOptions.map((task) => (
                      <option key={task.id} value={task.id}>{task.title}</option>
                    ))}
                  </select>
                  <span className="text-[11px] leading-4 text-muted-foreground">
                    {t("pi.rules.linkedTaskHint")}
                  </span>
                </label>
              ) : (
                <div className="grid gap-3">
                  <label className="grid gap-1 text-xs">
                    <span className="text-muted-foreground">{t("pi.rules.templateTitleLabel")}</span>
                    <Input
                      value={form.templateTitle}
                      onChange={(event) => setForm((current) => ({...current, templateTitle: event.target.value}))}
                      placeholder={t("pi.rules.templateTitlePlaceholder")}
                    />
                    <span className="text-[11px] leading-4 text-muted-foreground">
                      {t("pi.rules.templateHint")}
                    </span>
                  </label>
                  <label className="grid gap-1 text-xs">
                    <span className="text-muted-foreground">{t("pi.rules.templateDescriptionLabel")}</span>
                    <Textarea
                      value={form.templateDescription}
                      onChange={(event) => setForm((current) => ({...current, templateDescription: event.target.value}))}
                      rows={3}
                    />
                  </label>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <label className="grid gap-1 text-xs">
                      <span className="text-muted-foreground">{t("pi.rules.templatePriorityLabel")}</span>
                      <select
                        value={form.templatePriority}
                        onChange={(event) => setForm((current) => ({
                          ...current, templatePriority: event.target.value as PiTaskPriority,
                        }))}
                        className="h-9 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
                      >
                        {PI_TASK_PRIORITIES.map((priority) => (
                          <option key={priority} value={priority}>{t(PRIORITY_LABELS[priority])}</option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs">
                      <span className="text-muted-foreground">{t("pi.rules.templatePeriodLabel")}</span>
                      <select
                        value={form.templatePeriod}
                        onChange={(event) => setForm((current) => ({
                          ...current, templatePeriod: event.target.value as PiTaskTemplatePeriod,
                        }))}
                        className="h-9 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
                      >
                        {PI_TASK_TEMPLATE_PERIODS.map((period) => (
                          <option key={period} value={period}>{t(TEMPLATE_PERIOD_LABELS[period])}</option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs">
                      <span className="text-muted-foreground">{t("pi.rules.templateDueInDaysLabel")}</span>
                      <Input
                        type="number"
                        min={0}
                        max={3650}
                        value={form.templateDueInDays}
                        onChange={(event) => setForm((current) => ({...current, templateDueInDays: event.target.value}))}
                        placeholder={t("pi.rules.templateDueInDaysPlaceholder")}
                      />
                    </label>
                  </div>
                  <label className="grid gap-1 text-xs">
                    <span className="text-muted-foreground">{t("pi.rules.templateProjectKeyLabel")}</span>
                    <Input
                      value={form.templateProjectKey}
                      onChange={(event) => setForm((current) => ({...current, templateProjectKey: event.target.value}))}
                    />
                  </label>
                  <label className="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={form.templateAutoCompletable}
                      onChange={(event) => setForm((current) => ({
                        ...current, templateAutoCompletable: event.target.checked,
                      }))}
                      className="mt-0.5 size-4 rounded border-input"
                    />
                    <span className="grid gap-1">
                      <span className="text-muted-foreground">{t("pi.rules.templateAutoCompletableLabel")}</span>
                      <span className="text-[11px] leading-4 text-muted-foreground">
                        {t("pi.rules.templateAutoCompletableHint")}
                      </span>
                    </span>
                  </label>
                </div>
              )}

              <label className="grid gap-1 text-xs">
                <span className="text-muted-foreground">{t("pi.rules.criteriaLabel")}</span>
                <select
                  value={form.completionCriteriaType}
                  onChange={(event) => setForm((current) => ({
                    ...current, completionCriteriaType: event.target.value as PiCompletionCriteria["type"],
                  }))}
                  className="h-9 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
                >
                  {(["duePassed", "checklistComplete"] as const).map((type) => (
                    <option key={type} value={type}>{t(CRITERIA_LABELS[type])}</option>
                  ))}
                </select>
                <span className="text-[11px] leading-4 text-muted-foreground">
                  {t(CRITERIA_HINTS[form.completionCriteriaType])}
                </span>
              </label>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs">
              <span className="text-muted-foreground">{t("pi.rules.repeat")}</span>
              <select
                value={form.repeat}
                onChange={(event) => setForm((current) => ({
                  ...current,
                  repeat: event.target.value as RuleRepeat,
                }))}
                className="h-9 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
              >
                {RULE_REPEATS.map((repeat) => (
                  <option key={repeat} value={repeat}>{t(REPEAT_LABELS[repeat])}</option>
                ))}
              </select>
            </label>

            {form.repeat === "once" ? (
              <label className="grid gap-1 text-xs">
                <span className="text-muted-foreground">{t("pi.rules.dateTime")}</span>
                <Input
                  type="datetime-local"
                  value={form.dateTime}
                  onChange={(event) => setForm((current) => ({...current, dateTime: event.target.value}))}
                />
              </label>
            ) : null}

            {form.repeat === "every" ? (
              <div className="grid gap-1">
                <label className="grid gap-1 text-xs">
                  <span className="text-muted-foreground">{t("pi.rules.everyMinutes")}</span>
                  <Input
                    type="number"
                    min={1}
                    max={1440}
                    value={form.everyMinutes}
                    onChange={(event) => setForm((current) => ({
                      ...current,
                      everyMinutes: Number(event.target.value),
                    }))}
                  />
                </label>
                {everyTooFrequent ? (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    {t("pi.rules.everyHighFrequencyHint", {
                      minutes: everyMinutes,
                      daily: everyDailyCount,
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}

            {form.repeat === "monthly" ? (
              <>
                <label className="grid gap-1 text-xs">
                  <span className="text-muted-foreground">{t("pi.rules.dayOfMonth")}</span>
                  <Input
                    type="number"
                    min={1}
                    max={31}
                    value={form.dayOfMonth}
                    onChange={(event) => setForm((current) => ({
                      ...current,
                      dayOfMonth: Number(event.target.value),
                    }))}
                  />
                </label>
                <label className="grid gap-1 text-xs">
                  <span className="text-muted-foreground">{t("pi.rules.time")}</span>
                  <Input
                    type="time"
                    value={form.time}
                    onChange={(event) => setForm((current) => ({...current, time: event.target.value}))}
                  />
                </label>
              </>
            ) : null}

            {form.repeat === "daily" || form.repeat === "weekly" ? (
              <label className="grid gap-1 text-xs">
                <span className="text-muted-foreground">{t("pi.rules.time")}</span>
                <Input
                  type="time"
                  value={form.time}
                  onChange={(event) => setForm((current) => ({...current, time: event.target.value}))}
                />
              </label>
            ) : null}
          </div>

          {form.repeat === "monthly" && form.dayOfMonth > 28 ? (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              {t("pi.rules.monthlyShortHint", {day: form.dayOfMonth})}
            </p>
          ) : null}

          {form.repeat === "weekly" ? (
            <div className="grid gap-2">
              <span className="text-xs text-muted-foreground">{t("pi.rules.weekdays")}</span>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAY_LABELS.map((key, day) => {
                  const active = form.weekdays.includes(day);
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setForm((current) => ({
                        ...current,
                        weekdays: active
                          ? current.weekdays.filter((value) => value !== day)
                          : [...current.weekdays, day].sort((a, b) => a - b),
                      }))}
                      className={`size-8 rounded-full border text-xs font-medium transition ${
                        active ? "border-primary bg-primary text-white" : "hover:bg-muted"
                      }`}
                    >
                      {t(key)}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(PI_SCHEDULE_WEEKDAY_PRESETS).map(([preset, days]) => (
                  <Button
                    key={preset}
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => setForm((current) => ({...current, weekdays: days}))}
                  >
                    {t(PRESET_LABELS[preset] ?? preset)}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}

          <label className="grid gap-1 text-xs">
            <span className="text-muted-foreground">
              {form.kind === "digest" ? t("pi.rules.digestMessageLabel") : t("pi.rules.messageLabel")}
            </span>
            <Textarea
              rows={3}
              value={form.message}
              onChange={(event) => setForm((current) => ({...current, message: event.target.value}))}
              placeholder={
                form.kind === "digest"
                  ? t("pi.rules.digestMessagePlaceholder")
                  : t("pi.rules.messagePlaceholder")
              }
            />
          </label>

          <div className="rounded-xl border bg-muted/30 p-3">
            <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("pi.rules.preview")}</p>
            {preview.length === 0 ? (
              <p className="text-xs text-destructive">{t("pi.rules.previewEmpty")}</p>
            ) : (
              <ul className="grid gap-1">
                {preview.map((at, index) => (
                  <li key={at.toISOString()} className="flex items-center gap-2 text-xs">
                    <span className="w-4 text-muted-foreground">{index + 1}.</span>
                    <span className="font-mono">{formatAdminDateTime(at)}</span>
                    <span className="text-muted-foreground">{relativeText(at, now, t)}</span>
                  </li>
                ))}
              </ul>
            )}
            {spec ? (
              <p className="mt-2 font-mono text-[11px] text-muted-foreground">{spec}</p>
            ) : null}
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>{t("common.cancel")}</Button>
            <Button type="button" disabled={!canSave} onClick={() => void saveRule()}>
              {editingId ? t("common.save") : t("pi.rules.create")}
            </Button>
          </div>
        </div>
      </AdminDialog>

      <AdminDialog
        open={deleting !== null}
        onOpenChange={(open) => { if (!open) setDeleting(null); }}
        title={t("pi.rules.deleteTitle")}
      >
        <div className="grid gap-3 p-4">
          <p className="text-sm text-muted-foreground">{t("pi.rules.deleteBody")}</p>
          {deleting ? <p className="text-sm font-medium">{deleting.name}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDeleting(null)}>{t("common.cancel")}</Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => deleting && void removeRule(deleting.id)}
            >
              {t("common.delete")}
            </Button>
          </div>
        </div>
      </AdminDialog>

      <PiRuleHistoryDialog
        open={historyRule !== null}
        onOpenChange={(open) => { if (!open) setHistoryRule(null); }}
        rule={historyRule}
      />
    </div>
  );
}
