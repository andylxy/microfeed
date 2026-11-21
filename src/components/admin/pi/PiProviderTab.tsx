/**
 * Pi 助手 · AI 提供商 tab（ADR-0077 D7）。
 *
 * Workers AI 固定第 1 顺位、不进这张表；这里配的是「名录外第三方」：base URL、
 * model id、API 类型、API 密钥、优先级（ADR-0082）。密钥明文只在表单里短暂出现，
 * 提交后服务端立即加密入库，列表只回显末四位 hint；编辑留空表示不换 key。
 *
 * 校验口径全部由服务端给（https + 内网 hostname 拒绝 + 启用态要求 key 可用），
 * 前端只显示后端返回的文案，不复制一份规则。
 */

import {useCallback, useEffect, useState} from "react";

import {Plus, Server} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {PageHeader} from "@/components/ui/page-header";
import {ADMIN_URLS} from "@/shared/StringUtils";
import {PI_AI_API_TYPES, type PiAiApiType, type PiAiProvider} from "@/shared/Pi";
import {formatPiTime, readErrorMessage} from "./piFormat";

interface ProvidersResponse {
  entries: PiAiProvider[];
}

interface FormState {
  /** 空串 = 新建；非空 = 编辑该 id。 */
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiType: PiAiApiType;
  /** 明文输入：新建必填、编辑留空=不改 key。绝不回填 hint/密文。 */
  apiKey: string;
  /** 编辑态从实体带入的末四位提示，只读展示。 */
  apiKeyHint: string;
  priority: string;
}

const EMPTY_FORM: FormState = {
  id: "",
  name: "",
  baseUrl: "https://",
  modelId: "",
  apiType: "openai-completions",
  apiKey: "",
  apiKeyHint: "",
  priority: "100",
};

export function PiProviderTab() {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiAiProvider[]>([]);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiProviders(), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEntries(((await res.json()) as ProvidersResponse).entries ?? []);
    } catch {
      showToast(t("common.networkError"), "error");
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const update = useCallback((patch: Partial<FormState>) => {
    setForm((current) => ({...current, ...patch}));
  }, []);

  const openNew = useCallback(() => {
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  }, []);

  const startEdit = useCallback((provider: PiAiProvider) => {
    setForm({
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      modelId: provider.modelId,
      apiType: provider.apiType,
      // 绝不把 hint/密文塞进输入框：编辑换 key 才有值，留空=不改。
      apiKey: "",
      apiKeyHint: provider.apiKeyHint,
      priority: String(provider.priority),
    });
    setDialogOpen(true);
  }, []);

  const submit = useCallback(async () => {
    setBusy(true);
    // 优先级留空就不传，交给服务端默认值；传 `Number("")` 会变成 0 而被下界拒掉。
    const priority = form.priority.trim();
    const payload = {
      name: form.name.trim(),
      baseUrl: form.baseUrl.trim(),
      modelId: form.modelId.trim(),
      apiType: form.apiType,
      // 留空不传：编辑不改 key 时不覆盖库里的密文。
      ...(form.apiKey.trim() === "" ? {} : {apiKey: form.apiKey.trim()}),
      ...(priority === "" ? {} : {priority: Number(priority)}),
    };
    try {
      const res = form.id === ""
        ? await fetch(ADMIN_URLS.ajaxPiProviders(), {
            method: "POST",
            headers: {"content-type": "application/json"},
            body: JSON.stringify(payload),
          })
        : await fetch(ADMIN_URLS.ajaxPiProvider(form.id), {
            method: "PUT",
            headers: {"content-type": "application/json"},
            body: JSON.stringify(payload),
          });
      if (!res.ok) {
        showToast(await readErrorMessage(res, t("common.networkError")), "error");
        return;
      }
      setForm(EMPTY_FORM);
      setDialogOpen(false);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }, [form, load, t]);

  const toggle = useCallback(async (provider: PiAiProvider) => {
    setBusy(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiProviderToggle(provider.id), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({enabled: !provider.enabled}),
      });
      if (!res.ok) {
        // 启用前要求 Secret 已配：缺 Secret 是 500，这里把后端文案原样报出来。
        showToast(await readErrorMessage(res, t("common.networkError")), "error");
        return;
      }
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }, [load, t]);

  const remove = useCallback(async (provider: PiAiProvider) => {
    if (!window.confirm(t("pi.providers.confirmRemove", {name: provider.name}))) return;
    setBusy(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiProvider(provider.id), {method: "DELETE"});
      if (!res.ok) {
        showToast(await readErrorMessage(res, t("common.networkError")), "error");
        return;
      }
      if (form.id === provider.id) setForm(EMPTY_FORM);
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }, [form.id, load, t]);

  return (
    <div className="flex w-full flex-col gap-5 px-4 py-8 md:px-8">
      {/* 布局偏离记录：原复刻 talorys §89 居中窄栏 mx-auto max-w-3xl，已按用户要求改 w-full 铺满详情页（同 memory 页）。 */}
      <PageHeader
        title={t("pi.ui.tabProviders")}
        description={t("pi.providers.hint")}
        action={
          <Button type="button" size="sm" onClick={openNew}>
            <Plus /> {t("pi.providers.create")}
          </Button>
        }
      />

      {entries.length === 0 ? (
        <EmptyState
          icon={<Server />}
          title={t("pi.providers.empty")}
          action={
            <Button type="button" size="sm" onClick={openNew}>
              <Plus /> {t("pi.providers.create")}
            </Button>
          }
        />
      ) : (
        <section className="divide-y divide-border overflow-hidden rounded-[14px] border bg-card shadow-xs">
          {entries.map((provider) => (
            <div key={provider.id} className="flex flex-wrap items-start gap-3 p-4">
              <div className="min-w-0 flex-1 basis-[calc(100%-6rem)]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{provider.name}</span>
                  <Badge tone={provider.enabled ? "success" : "neutral"}>
                    {provider.enabled
                      ? t("pi.providers.statusEnabled")
                      : t("pi.providers.statusDisabled")}
                  </Badge>
                  <Badge>{provider.apiType}</Badge>
                  <Badge tone="accent">
                    {t("pi.providers.priority")} {provider.priority}
                  </Badge>
                </div>
                <p className="mt-1.5 break-all font-mono text-xs text-muted-foreground">
                  {provider.baseUrl} · {provider.modelId} · {provider.apiKeyHint || "—"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("pi.providers.lastError")}: {provider.lastError ?? t("pi.providers.lastErrorNone")}
                  {provider.lastErrorAt ? ` (${formatPiTime(provider.lastErrorAt)})` : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button type="button" variant="ghost" size="sm" onClick={() => startEdit(provider)}>
                  {t("pi.providers.edit")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void toggle(provider)}
                >
                  {provider.enabled ? t("pi.providers.disable") : t("pi.providers.enable")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void remove(provider)}
                >
                  {t("pi.providers.remove")}
                </Button>
              </div>
            </div>
          ))}
        </section>
      )}

      <AdminDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={form.id === "" ? t("pi.providers.create") : t("pi.providers.edit")}
      >
        <div className="grid gap-3 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("pi.providers.name")}</span>
              <Input value={form.name} onChange={(e) => update({name: e.target.value})} placeholder={t("pi.providers.name")} />
            </label>
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("pi.providers.baseUrl")}</span>
              <Input value={form.baseUrl} onChange={(e) => update({baseUrl: e.target.value})} placeholder={t("pi.providers.baseUrl")} />
            </label>
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("pi.providers.modelId")}</span>
              <Input value={form.modelId} onChange={(e) => update({modelId: e.target.value})} placeholder={t("pi.providers.modelId")} />
            </label>
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("pi.providers.apiType")}</span>
              <select
                value={form.apiType}
                onChange={(e) => update({apiType: e.target.value as PiAiApiType})}
                className="h-9 rounded-[10px] border border-input bg-background px-3 text-sm"
              >
                {PI_AI_API_TYPES.map((apiType) => (
                  <option key={apiType} value={apiType}>{apiType}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("pi.providers.apiKey")}</span>
              <Input
                type="password"
                autoComplete="off"
                value={form.apiKey}
                onChange={(e) => update({apiKey: e.target.value})}
                placeholder={t("pi.providers.apiKey")}
              />
              <span className="text-xs text-muted-foreground">
                {form.apiKeyHint
                  ? `${t("pi.providers.apiKeyKeepHint")} (${form.apiKeyHint})`
                  : t("pi.providers.apiKeyKeepHint")}
              </span>
            </label>
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("pi.providers.priority")}</span>
              <Input value={form.priority} onChange={(e) => update({priority: e.target.value})} placeholder={t("pi.providers.priority")} inputMode="numeric" />
            </label>
          </div>
          <p className="text-xs text-muted-foreground">{t("pi.providers.secretHint")}</p>
          <p className="text-xs text-muted-foreground">{t("pi.providers.nameVsModelHint")}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
              {t("pi.providers.cancel")}
            </Button>
            <Button type="button" disabled={busy} onClick={() => void submit()}>
              {form.id === "" ? t("pi.providers.create") : t("pi.providers.save")}
            </Button>
          </div>
        </div>
      </AdminDialog>
    </div>
  );
}
