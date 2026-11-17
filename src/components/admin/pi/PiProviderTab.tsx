/**
 * Pi 助手 · AI 提供商 tab（ADR-0077 D7）。
 *
 * Workers AI 固定第 1 顺位、不进这张表；这里配的是「名录外第三方」：base URL、
 * model id、API 类型、Secret **名**、优先级。密钥值由 `wrangler secret put` 单独
 * 管理，页面只填名称——表单里没有任何存密钥的字段，服务端 schema 也会拒掉
 * `apiKey` / `secret` 这类额外字段。
 *
 * 校验口径全部由服务端给（https + 内网 hostname 拒绝 + 启用态要求 Secret 已配），
 * 前端只显示后端返回的文案，不复制一份规则。
 */

import {useCallback, useEffect, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Button} from "@/components/ui/button";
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
  apiKeyRef: string;
  priority: string;
}

const EMPTY_FORM: FormState = {
  id: "",
  name: "",
  baseUrl: "https://",
  modelId: "",
  apiType: "openai-completions",
  apiKeyRef: "",
  priority: "100",
};

export function PiProviderTab() {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiAiProvider[]>([]);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);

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

  const startEdit = useCallback((provider: PiAiProvider) => {
    setForm({
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      modelId: provider.modelId,
      apiType: provider.apiType,
      apiKeyRef: provider.apiKeyRef,
      priority: String(provider.priority),
    });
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
      apiKeyRef: form.apiKeyRef.trim(),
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
    <div className="flex flex-col gap-4">
      <p className="text-xs text-muted-foreground">{t("pi.providers.hint")}</p>

      <div className="flex flex-col gap-2 rounded-[14px] border bg-card p-4 shadow-xs">
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <input
            value={form.name}
            onChange={(event) => update({name: event.target.value})}
            className="rounded-md border bg-background p-2"
            placeholder={t("pi.providers.name")}
          />
          <input
            value={form.baseUrl}
            onChange={(event) => update({baseUrl: event.target.value})}
            className="rounded-md border bg-background p-2"
            placeholder={t("pi.providers.baseUrl")}
          />
          <input
            value={form.modelId}
            onChange={(event) => update({modelId: event.target.value})}
            className="rounded-md border bg-background p-2"
            placeholder={t("pi.providers.modelId")}
          />
          <select
            value={form.apiType}
            onChange={(event) => update({apiType: event.target.value as PiAiApiType})}
            className="rounded-md border bg-background p-2"
          >
            {PI_AI_API_TYPES.map((apiType) => (
              <option key={apiType} value={apiType}>{apiType}</option>
            ))}
          </select>
          <input
            value={form.apiKeyRef}
            onChange={(event) => update({apiKeyRef: event.target.value})}
            className="rounded-md border bg-background p-2"
            placeholder={t("pi.providers.apiKeyRef")}
          />
          <input
            value={form.priority}
            onChange={(event) => update({priority: event.target.value})}
            className="rounded-md border bg-background p-2"
            placeholder={t("pi.providers.priority")}
          />
        </div>
        <p className="text-xs text-muted-foreground">{t("pi.providers.secretHint")}</p>
        <div className="flex gap-2">
          <Button type="button" disabled={busy} onClick={() => void submit()}>
            {form.id === "" ? t("pi.providers.create") : t("pi.providers.save")}
          </Button>
          {form.id === "" ? null : (
            <Button type="button" variant="outline" onClick={() => setForm(EMPTY_FORM)}>
              {t("pi.providers.cancel")}
            </Button>
          )}
        </div>
      </div>

      <section className="flex flex-col gap-2">
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("pi.providers.empty")}</p>
        ) : (
          entries.map((provider) => (
            <div key={provider.id} className="rounded-md border bg-card p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium">{provider.name}</span>
                <span className="font-mono text-muted-foreground">{provider.modelId}</span>
                <span className="text-muted-foreground">{provider.apiType}</span>
                <span className="text-muted-foreground">
                  {t("pi.providers.priority")} {provider.priority}
                </span>
                <span className={provider.enabled ? "text-emerald-600" : "text-muted-foreground"}>
                  {provider.enabled ? t("pi.providers.statusEnabled") : t("pi.providers.statusDisabled")}
                </span>
              </div>
              <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                {provider.baseUrl} · {provider.apiKeyRef}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("pi.providers.lastError")}: {provider.lastError ?? t("pi.providers.lastErrorNone")}
                {provider.lastErrorAt ? ` (${formatPiTime(provider.lastErrorAt)})` : ""}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => startEdit(provider)}>
                  {t("pi.providers.edit")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void toggle(provider)}
                >
                  {provider.enabled ? t("pi.providers.disable") : t("pi.providers.enable")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void remove(provider)}
                >
                  {t("pi.providers.remove")}
                </Button>
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
