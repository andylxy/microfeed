import {useState} from "react";

import ApiReference from "@/components/api/ApiReference";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {useTranslation} from "@/client/i18n";
import type {ApiAccessSettings} from "@/shared/Api";

interface Props {
  document: Record<string, unknown>;
  origin: string;
  settings: ApiAccessSettings;
}

export default function ApiExplorerApp({
  document,
  origin,
  settings,
}: Props) {
  const {t} = useTranslation();
  // API Key 直连通道已下线（ADR-0075）：Try-It 只接受调用方自有的 OAuth access
  // token，粘贴后仅在页面内存中使用，不落库。
  const [token, setToken] = useState("");
  const effectiveToken = token.trim();
  const disabled = !settings.enabled || !effectiveToken;

  return (
    <div className="grid gap-4">
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="w-full max-w-sm">
          <Label htmlFor="api-token">{t("api.credentialForTestRequests")}</Label>
          <Input
            autoComplete="off"
            className="mt-2"
            id="api-token"
            onChange={(event) => setToken(event.target.value)}
            type="password"
            value={token}
          />
          <p className="mt-2 text-xs text-muted-foreground">
            {settings.enabled
              ? t("api.credentialStaysInMemory")
              : t("api.apiAccessDisabled")}
          </p>
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border bg-background">
        <ApiReference
          key={settings.enabled ? "enabled" : "disabled"}
          apiKey={effectiveToken || undefined}
          document={document}
          followDocumentColorMode
          origin={origin}
          pinSidebarFooterToPageBottom
          requestsDisabled={disabled}
        />
      </div>
    </div>
  );
}
