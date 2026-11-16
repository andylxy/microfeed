/**
 * Pi 助手 · 提醒 tab（ADR-0077 T04）：规则 CRUD + 立即执行 + 最近执行记录。
 *
 * 触发通道是每小时 cron（`maintenance.ts` 第三分支），最坏延迟 3599 秒；
 * 这里的「立即执行」直接调 fireRule，不走 cron。
 */

import {useCallback, useEffect, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Button} from "@/components/ui/button";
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

export function PiRuleTab() {
  const {t} = useTranslation();
  const [rules, setRules] = useState<PiRule[]>([]);
  const [runs, setRuns] = useState<PiRuleRun[]>([]);
  const [name, setName] = useState("");
  const [spec, setSpec] = useState("daily:09:00");
  const [message, setMessage] = useState("");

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

  const createRule = useCallback(async () => {
    const ruleName = name.trim();
    const ruleSpec = spec.trim();
    if (!ruleName || !ruleSpec) return;
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiRules(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({name: ruleName, scheduleSpec: ruleSpec, message: message.trim()}),
      });
      if (res.status === 400) {
        showToast(t("errors.pi.invalidInput"), "error");
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setName("");
      setMessage("");
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [load, message, name, spec, t]);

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

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 rounded-[14px] border bg-card p-4 shadow-xs">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          className="rounded-md border bg-background p-2"
          placeholder={t("pi.rules.namePlaceholder")}
        />
        <input
          value={spec}
          onChange={(event) => setSpec(event.target.value)}
          className="rounded-md border bg-background p-2 font-mono text-xs"
          placeholder={t("pi.rules.specPlaceholder")}
        />
        <input
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          className="rounded-md border bg-background p-2"
          placeholder={t("pi.rules.messagePlaceholder")}
        />
        <Button type="button" onClick={() => void createRule()}>{t("pi.rules.create")}</Button>
      </div>

      <section className="flex flex-col gap-2">
        {rules.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("pi.rules.empty")}</p>
        ) : (
          rules.map((rule) => (
            <div key={rule.id} className="rounded-md border bg-card p-3">
              <div className="flex items-center gap-2">
                <p className="text-sm font-medium">{rule.name}</p>
                <span className="text-xs text-muted-foreground">{t(KIND_LABELS[rule.kind])}</span>
                <span className="text-xs text-muted-foreground">
                  {rule.enabled ? t("pi.rules.enabled") : t("pi.rules.disabled")}
                </span>
              </div>
              <p className="mt-1 font-mono text-xs text-muted-foreground">{rule.scheduleSpec}</p>
              <p className="text-xs text-muted-foreground">
                {t("pi.rules.nextRun")}: {rule.nextRunAt ?? "—"} · {t("pi.rules.runCount")}: {rule.runCount}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => void runRule(rule.id)}>
                  {t("pi.rules.run")}
                </Button>
                <Button type="button" variant="outline" onClick={() => void toggleRule(rule)}>
                  {rule.enabled ? t("pi.rules.disabled") : t("pi.rules.enabled")}
                </Button>
                <Button type="button" variant="outline" onClick={() => void removeRule(rule.id)}>
                  {t("pi.rules.remove")}
                </Button>
              </div>
            </div>
          ))
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t("pi.rules.runs")}</h3>
        {runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("pi.rules.runsEmpty")}</p>
        ) : (
          runs.map((run) => (
            <div key={run.id} className="rounded-md border bg-card p-2 text-xs">
              <span className="font-medium">{run.startedAt}</span>
              <span className="ml-2 text-muted-foreground">{run.status}</span>
              {run.result ? <span className="ml-2">{run.result}</span> : null}
              {run.error ? <span className="ml-2 text-destructive">{run.error}</span> : null}
            </div>
          ))
        )}
      </section>
    </div>
  );
}
