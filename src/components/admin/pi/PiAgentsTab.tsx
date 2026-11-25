/**
 * Pi 助手 · Agent 管理 tab（ADR-0096；ADR-0098 加内置默认卡片与「设为默认」）。
 *
 * 全站共享的 agent 预设由超管配置：人设 + 工具勾选 + 启停。普通用户进不了本页
 * （read 码在 astro 层挡），写操作按 canManage prop 显隐，端点仍走 manage 码守卫。
 * 可用工具清单来自 list 响应的 availableTools（server 名单是唯一真源），前端
 * 不复制一份白名单，也不展示工具内部实现。
 *
 * 列表首项是合成出来的内置默认条目（`builtin`，id 为空串）：人设取共享底座、
 * 工具取全量，只读查看 + 可复制成预设。没有预设被设为默认时，它负责回答新会话。
 */

import {useCallback, useEffect, useState} from "react";

import {Plus, Server, Star} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {PageHeader} from "@/components/ui/page-header";
import {Textarea} from "@/components/ui/textarea";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {PiAgentPreset} from "@/shared/Pi";
import {formatPiTime, readErrorMessage} from "./piFormat";

interface AgentsResponse {
  entries: PiAgentPreset[];
  availableTools: string[];
}

interface FormState {
  id: string;
  name: string;
  description: string;
  instructions: string;
  toolNames: string[];
}

const EMPTY_FORM: FormState = {
  id: "",
  name: "",
  description: "",
  instructions: "",
  toolNames: [],
};

export function PiAgentsTab({canManage}: {canManage: boolean}) {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiAgentPreset[]>([]);
  const [availableTools, setAvailableTools] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [readOnlyDialog, setReadOnlyDialog] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiAgents(), {cache: "no-store"});
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      const data = (await res.json()) as AgentsResponse;
      setEntries(data.entries);
      setAvailableTools(data.availableTools);
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setReadOnlyDialog(false);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  /** 把内置默认的人设与工具抄进新建表单，人工改完保存成一条预设。 */
  const openCopy = (preset: PiAgentPreset) => {
    setReadOnlyDialog(false);
    setForm({
      id: "",
      name: `${t("pi.agents.builtinName")} 1`,
      description: "",
      instructions: preset.instructions,
      toolNames: [...preset.toolNames],
    });
    setDialogOpen(true);
  };

  const openEdit = (preset: PiAgentPreset) => {
    setReadOnlyDialog(false);
    setForm({
      id: preset.id,
      name: preset.name,
      description: preset.description,
      instructions: preset.instructions,
      toolNames: [...preset.toolNames],
    });
    setDialogOpen(true);
  };

  const openView = (preset: PiAgentPreset) => {
    setReadOnlyDialog(true);
    setForm({
      id: "",
      name: preset.builtin ? t("pi.agents.builtinName") : preset.name,
      description: preset.description,
      instructions: preset.instructions,
      toolNames: [...preset.toolNames],
    });
    setDialogOpen(true);
  };

  const toggleTool = (name: string) => {
    setForm((current) => ({
      ...current,
      toolNames: current.toolNames.includes(name)
        ? current.toolNames.filter((tool) => tool !== name)
        : [...current.toolNames, name],
    }));
  };

  const save = async () => {
    setSaving(true);
    try {
      const body = {
        name: form.name,
        description: form.description,
        instructions: form.instructions,
        toolNames: form.toolNames,
      };
      const url = form.id ? ADMIN_URLS.ajaxPiAgent(form.id) : ADMIN_URLS.ajaxPiAgents();
      const res = await fetch(url, {
        method: form.id ? "PATCH" : "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      showToast(t("common.updated"), "success");
      setDialogOpen(false);
      await load();
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (preset: PiAgentPreset) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiAgentToggle(preset.id), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({enabled: !preset.enabled}),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      await load();
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
    }
  };

  const setAsDefault = async (preset: PiAgentPreset) => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiAgentDefault(preset.id), {method: "POST"});
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      showToast(t("common.updated"), "success");
      await load();
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
    }
  };

  const remove = async (preset: PiAgentPreset) => {
    if (!window.confirm(t("pi.agents.confirmRemove", {name: preset.name}))) return;
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiAgent(preset.id), {method: "DELETE"});
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      await load();
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
    }
  };

  const label = (preset: PiAgentPreset) =>
    preset.builtin ? t("pi.agents.builtinName") : preset.name;

  return (
    <>
      <PageHeader
        title={t("pageTitle.piAgents")}
        description={t("pi.agents.hint")}
        action={canManage ? (
          <Button onClick={openCreate}>
            <Plus className="size-4" />
            {t("pi.agents.create")}
          </Button>
        ) : undefined}
      />

      {loading ? (
        <p className="text-muted-foreground text-sm">…</p>
      ) : entries.length === 0 ? (
        <EmptyState title={t("pi.agents.empty")} icon={<Server />} />
      ) : (
        <div className="space-y-3">
          {entries.map((preset) => (
            <div
              key={preset.id === "" ? "__builtin__" : preset.id}
              className="border-border bg-card flex items-start justify-between gap-4 rounded-lg border p-4"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{label(preset)}</span>
                  {preset.builtin && (
                    <Badge tone="neutral">{t("pi.agents.builtinBadge")}</Badge>
                  )}
                  {preset.isDefault && (
                    <Badge tone="success">{t("pi.agents.currentDefault")}</Badge>
                  )}
                  {!preset.builtin && !preset.isDefault && (
                    <Badge tone={preset.enabled ? "success" : "neutral"}>
                      {t(preset.enabled ? "pi.agents.statusEnabled" : "pi.agents.statusDisabled")}
                    </Badge>
                  )}
                </div>
                {preset.builtin ? (
                  <p className="text-muted-foreground mt-1 text-sm">
                    {t("pi.agents.builtinHint")}
                  </p>
                ) : (
                  preset.description && (
                    <p className="text-muted-foreground mt-1 text-sm">{preset.description}</p>
                  )
                )}
                <p className="text-muted-foreground mt-1 text-xs">
                  {t("pi.agents.toolCount", {count: preset.toolNames.length})}
                  {!preset.builtin && ` · ${formatPiTime(preset.updatedAt)}`}
                </p>
                {preset.builtin && (
                  <p className="text-muted-foreground mt-1 text-xs">
                    {t("pi.agents.builtinReadonly")}
                  </p>
                )}
                {preset.isDefault && !preset.builtin && (
                  <p className="text-muted-foreground mt-1 text-xs">
                    {t("pi.agents.defaultLocked")}
                  </p>
                )}
              </div>
              {canManage && (
                <div className="flex shrink-0 gap-2">
                  {preset.builtin ? (
                    <>
                      <Button variant="outline" size="sm" onClick={() => openView(preset)}>
                        {t("pi.agents.view")}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => openCopy(preset)}>
                        {t("pi.agents.copyFromBuiltin")}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button variant="outline" size="sm" onClick={() => openEdit(preset)}>
                        {t("pi.agents.edit")}
                      </Button>
                      {!preset.isDefault && (
                        <Button variant="outline" size="sm" onClick={() => void setAsDefault(preset)}>
                          <Star className="size-3.5" />
                          {t("pi.agents.setDefault")}
                        </Button>
                      )}
                      {!preset.isDefault && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void toggleEnabled(preset)}
                          >
                            {t(preset.enabled ? "pi.agents.disable" : "pi.agents.enable")}
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            onClick={() => void remove(preset)}
                          >
                            {t("pi.agents.remove")}
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <AdminDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={t(
          readOnlyDialog
            ? "pi.agents.view"
            : form.id
              ? "pi.agents.edit"
              : "pi.agents.create",
        )}
      >
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium">{t("pi.agents.name")}</label>
            <Input
              value={form.name}
              disabled={readOnlyDialog}
              onChange={(event) => setForm({...form, name: event.target.value})}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">{t("pi.agents.description")}</label>
            <Input
              value={form.description}
              disabled={readOnlyDialog}
              onChange={(event) => setForm({...form, description: event.target.value})}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">{t("pi.agents.instructions")}</label>
            <p className="text-muted-foreground mb-1 text-xs">{t("pi.agents.instructionsHint")}</p>
            <Textarea
              rows={8}
              value={form.instructions}
              disabled={readOnlyDialog}
              onChange={(event) => setForm({...form, instructions: event.target.value})}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">{t("pi.agents.tools")}</label>
            <p className="text-muted-foreground mb-2 text-xs">{t("pi.agents.toolsHint")}</p>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
              {availableTools.map((name) => (
                <label key={name} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.toolNames.includes(name)}
                    disabled={readOnlyDialog}
                    onChange={() => toggleTool(name)}
                  />
                  <span className="truncate">{name}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              {t(readOnlyDialog ? "common.close" : "pi.agents.cancel")}
            </Button>
            {!readOnlyDialog && (
              <Button onClick={() => void save()} disabled={saving}>
                {t("pi.agents.save")}
              </Button>
            )}
          </div>
        </div>
      </AdminDialog>
    </>
  );
}
