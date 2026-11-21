/**
 * Pi 助手 · 提醒 tab（ADR-0077 T04）：规则 CRUD + 立即执行 + 最近执行记录。
 *
 * 触发通道是每小时 cron（`maintenance.ts` 第三分支），最坏延迟 3599 秒；
 * 这里的「立即执行」直接调 fireRule，不走 cron。
 */

import {useCallback, useEffect, useState} from "react";

import {AlarmClock, Bell, Bot, ListChecks, Pencil, Play, Plus, Trash2} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import AdminSwitch from "@/components/admin/shared/AdminSwitch";
import {Badge, type BadgeTone} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {PageHeader} from "@/components/ui/page-header";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {PiRule, PiRuleKind, PiRuleRun} from "@/shared/Pi";

interface RulesResponse {
  entries: PiRule[];
}

interface RunsResponse {
  entries: PiRuleRun[];
}

const KIND_LABELS: Record<PiRuleKind, string> = {
  reminder: "pi.rules.kindReminder",
  digest: "pi.rules.kindDigest",
  agent_prompt: "pi.rules.kindAgentPrompt",
};

const KIND_TONE: Record<PiRuleKind, BadgeTone> = {
  reminder: "accent",
  digest: "success",
  agent_prompt: "warning",
};

const KIND_ICON: Record<PiRuleKind, typeof Bell> = {
  reminder: Bell,
  digest: ListChecks,
  agent_prompt: Bot,
};

const RUN_TONE: Record<PiRuleRun["status"], BadgeTone> = {
  running: "accent",
  ok: "success",
  failed: "danger",
};

/** 运行状态文案与 KIND_LABELS 同路，全部由 i18n 提供，禁止渲染原始枚举。 */
const RUN_LABELS: Record<PiRuleRun["status"], string> = {
  running: "pi.rules.runRunning",
  ok: "pi.rules.runOk",
  failed: "pi.rules.runFailed",
};

/** 最近执行筛选文案（参照 talorys 的 All/Failed/Skipped，本模块只有 ok/failed 两态）。 */
const RUN_FILTER_LABELS: Record<"all" | "ok" | "failed", string> = {
  all: "pi.ui.filterAll",
  ok: "pi.rules.runOk",
  failed: "pi.rules.runFailed",
};

export function PiRuleTab() {
  const {t} = useTranslation();
  const [rules, setRules] = useState<PiRule[]>([]);
  const [runs, setRuns] = useState<PiRuleRun[]>([]);
  const [name, setName] = useState("");
  const [spec, setSpec] = useState("daily:09:00");
  const [message, setMessage] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  /** 空 = 新建；非空 = 编辑该提醒。端点 PUT 支持 name/kind/message/scheduleSpec。 */
  const [editingId, setEditingId] = useState("");
  /** 最近执行筛选，参照 talorys Automations 的 RunFilterTabs。 */
  type RunFilter = "all" | "ok" | "failed";
  const [runFilter, setRunFilter] = useState<RunFilter>("all");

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

  const openNew = useCallback(() => {
    setEditingId("");
    setName("");
    setSpec("daily:09:00");
    setMessage("");
    setDialogOpen(true);
  }, []);

  const openEdit = useCallback((rule: PiRule) => {
    setEditingId(rule.id);
    setName(rule.name);
    setSpec(rule.scheduleSpec);
    setMessage(rule.message);
    setDialogOpen(true);
  }, []);

  const saveRule = useCallback(async () => {
    const ruleName = name.trim();
    const ruleSpec = spec.trim();
    if (!ruleName || !ruleSpec) return;
    const payload = {name: ruleName, scheduleSpec: ruleSpec, message: message.trim()};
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
  }, [editingId, load, message, name, spec, t]);

  const runRule = useCallback(async (id: string) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiRuleRun(id), {method: "POST"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, t]);

  const removeRule = useCallback(async (id: string) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiRule(id), {method: "DELETE"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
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

  const renderRule = (rule: PiRule) => {
    const Icon = KIND_ICON[rule.kind];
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
          <p className="mt-0.5 font-mono text-xs text-muted-foreground">{rule.scheduleSpec}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("pi.rules.nextRun")}: {rule.nextRunAt ?? "—"} · {t("pi.rules.runCount")}: {rule.runCount}
          </p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t("pi.rules.run")} onClick={() => void runRule(rule.id)}>
            <Play />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t("pi.rules.edit")} onClick={() => openEdit(rule)}>
            <Pencil />
          </Button>
          <AdminSwitch checked={rule.enabled} onCheckedChange={() => void toggleRule(rule)} />
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t("pi.rules.remove")} onClick={() => void removeRule(rule.id)}>
            <Trash2 />
          </Button>
        </div>
      </li>
    );
  };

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
                  return (
                    <div key={rule.id} className="min-w-44 shrink-0 rounded-xl border bg-card px-4 py-3 shadow-xs">
                      <div className="flex items-center gap-2 text-primary">
                        <Icon className="size-4" />
                        <span className="truncate text-sm font-medium">{rule.name}</span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{rule.nextRunAt}</p>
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
            {(() => {
              const visible = runFilter === "all" ? runs : runs.filter((run) => run.status === runFilter);
              return visible.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">{t("pi.rules.runsEmpty")}</p>
              ) : (
                <div className="divide-y divide-border overflow-hidden rounded-[14px] border bg-card shadow-xs">
                  {visible.map((run) => (
                    <div key={run.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-xs">
                      <Badge tone={RUN_TONE[run.status]}>{t(RUN_LABELS[run.status])}</Badge>
                      <span className="font-medium">{run.startedAt}</span>
                      {run.result ? <span className="text-muted-foreground">{run.result}</span> : null}
                      {run.error ? <span className="text-destructive">{run.error}</span> : null}
                    </div>
                  ))}
                </div>
              );
            })()}
          </section>
        </>
      )}

      <AdminDialog open={dialogOpen} onOpenChange={setDialogOpen} title={editingId ? t("pi.rules.edit") : t("pi.rules.newRule")}>
        <div className="grid gap-3 p-4">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("pi.rules.namePlaceholder")} />
          <Input value={spec} onChange={(e) => setSpec(e.target.value)} placeholder={t("pi.rules.specPlaceholder")} className="font-mono text-xs" />
          <Input value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t("pi.rules.messagePlaceholder")} />
          <p className="text-xs text-muted-foreground">{t("pi.rules.specPlaceholder")}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>{t("common.cancel")}</Button>
            <Button type="button" onClick={() => void saveRule()}>{editingId ? t("common.save") : t("pi.rules.create")}</Button>
          </div>
        </div>
      </AdminDialog>
    </div>
  );
}
