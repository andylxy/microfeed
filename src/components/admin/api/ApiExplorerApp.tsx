import {useMemo, useRef, useState, type ReactNode} from "react";
import {CheckIcon, CopyIcon} from "lucide-react";

import {useTranslation} from "@/client/i18n";
import {showToast} from "@/client/ToastUtils";
import {
  AdminGroupTree,
  type AdminTreeGroup,
} from "@/components/admin/shared/AdminGroupTree";
import AdminSectionCard from "@/components/admin/shared/AdminSectionCard";
import {AdminTreeNavLayout} from "@/components/admin/shared/AdminTreeNavLayout";
import {Button} from "@/components/ui/button";
import {cn} from "@/lib/utils";
import {
  API_EXPLORER_CATEGORY_IDS,
  API_EXPLORER_ENDPOINTS,
  apiExplorerParameters,
  apiExplorerPermissionCodes,
  buildApiExplorerCurl,
  buildApiExplorerGroups,
  defaultApiExplorerEndpoint,
  hasApiExplorerVersionGate,
  type ApiExplorerAuth,
  type ApiExplorerCategoryId,
  type ApiExplorerEndpoint,
  type ApiExplorerParamLocation,
  type ApiExplorerParamRequirement,
} from "@/shared/ApiExplorerCatalog";

const CODE_CLASS = "rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground";
/** 详情页定义列表沿用 07 册全局范式，不自创间距。 */
const DEFINITION_LIST_CLASS = "grid gap-x-6 gap-y-3 sm:grid-cols-2";
/** 代码块沿用 WebhookDeliveriesApp.tsx:174 的 `<pre>` 范式。 */
const PRE_CLASS = "max-h-80 overflow-auto rounded-lg bg-muted p-3 text-xs";
const CARD_NOTE_CLASS = "text-xs text-muted-foreground";

function DetailRow({label, children}: {label: string; children: ReactNode}) {
  return (
    <div className="grid gap-1">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">{children}</dd>
    </div>
  );
}

/** 分类、鉴权、参数位置与必填三态用字面量 `t()` 表：让 `check-i18n` 的字面扫描能逐键校验。 */
function useExplorerLabels() {
  const {t} = useTranslation();
  return useMemo(() => ({
    categories: {
      navigation: t("api.explorerDetail.categories.navigation"),
      content: t("api.explorerDetail.categories.content"),
      account: t("api.explorerDetail.categories.account"),
      version: t("api.explorerDetail.categories.version"),
      permission: t("api.explorerDetail.categories.permission"),
    } satisfies Record<ApiExplorerCategoryId, string>,
    authKinds: {
      "login-credential": t("api.explorerDetail.authKinds.loginCredential"),
      public: t("api.explorerDetail.authKinds.public"),
      self: t("api.explorerDetail.authKinds.self"),
    } satisfies Record<ApiExplorerAuth, string>,
    paramKinds: {
      query: t("api.explorerDetail.paramKinds.query"),
      body: t("api.explorerDetail.paramKinds.body"),
      header: t("api.explorerDetail.paramKinds.header"),
    } satisfies Record<ApiExplorerParamLocation, string>,
    required: {
      yes: t("api.explorerDetail.requiredYes"),
      no: t("api.explorerDetail.requiredNo"),
      conditional: t("api.explorerDetail.requiredConditional"),
    } satisfies Record<ApiExplorerParamRequirement, string>,
    treeRoot: t("api.explorerDetail.treeRoot"),
    method: t("api.explorerDetail.method"),
    path: t("api.explorerDetail.path"),
    auth: t("api.explorerDetail.auth"),
    permission: t("api.explorerDetail.permission"),
    permissionAnyOf: t("api.explorerDetail.permissionAnyOf"),
    permissionNone: t("api.explorerDetail.permissionNone"),
    permissionSelf: t("api.explorerDetail.permissionSelf"),
    envelope: t("api.explorerDetail.envelope"),
    envelopeLegacy: t("api.explorerDetail.envelopeLegacy"),
    envelopePlain: t("api.explorerDetail.envelopePlain"),
    sourceFile: t("api.explorerDetail.sourceFile"),
    summary: t("api.explorerDetail.summary"),
    headAlias: t("api.explorerDetail.headAlias"),
    versionGate: t("api.explorerDetail.versionGate"),
    notes: t("api.explorerDetail.notes"),
    example: t("api.explorerDetail.example"),
    responseExample: t("api.explorerDetail.responseExample"),
    parameters: t("api.explorerDetail.parameters"),
    paramName: t("api.explorerDetail.paramName"),
    paramLocation: t("api.explorerDetail.paramLocation"),
    paramRequired: t("api.explorerDetail.paramRequired"),
    paramExample: t("api.explorerDetail.paramExample"),
    paramNote: t("api.explorerDetail.paramNote"),
    paramsNone: t("api.explorerDetail.paramsNone"),
    copyExample: t("api.explorerDetail.copyExample"),
    copied: t("api.explorerDetail.copied"),
    copyFailed: t("api.explorerDetail.copyFailed"),
    placeholderNote: t("api.explorerDetail.placeholderNote"),
    legacyEnvelopeNote: t("api.explorerDetail.legacyEnvelopeNote"),
    errorResponseNote: t("api.explorerDetail.errorResponseNote"),
  }), [t]);
}

/** 目录里的响应示例是结构化对象；展示层只负责缩进，不再解析 JSON 文本。 */
function formatExample(value: object): string {
  return JSON.stringify(value, null, 2);
}

export default function ApiExplorerApp() {
  const labels = useExplorerLabels();
  const [expandedKeys, setExpandedKeys] = useState<readonly string[]>([
    API_EXPLORER_CATEGORY_IDS[0],
  ]);
  const [selected, setSelected] = useState<ApiExplorerEndpoint>(defaultApiExplorerEndpoint);
  const [copied, setCopied] = useState(false);
  const curlRef = useRef<HTMLPreElement>(null);

  const groups: AdminTreeGroup[] = useMemo(
    () => buildApiExplorerGroups().map((group) => ({
      key: group.key,
      label: labels.categories[group.key],
      count: group.endpoints.length,
      leaves: group.endpoints.map((endpoint) => ({
        id: endpoint.id,
        label: endpoint.path,
        description: endpoint.summary,
      })),
    })),
    [labels.categories],
  );

  const selectedCodes = apiExplorerPermissionCodes(selected);
  const selectedParams = useMemo(() => apiExplorerParameters(selected), [selected]);
  const selectedCurl = useMemo(() => buildApiExplorerCurl(selected), [selected]);
  const selectedResponse = useMemo(
    () => formatExample(selected.responseExample), [selected],
  );
  const selectedError = useMemo(
    () => selected.errorExample === undefined ? null : formatExample(selected.errorExample),
    [selected],
  );

  // 手风琴：点已展开的分组收起，点其它分组只展开它一个。
  const toggleGroup = (key: string) => {
    setExpandedKeys((current) =>
      current.length === 1 && current[0] === key ? [] : [key]);
  };

  const selectLeaf = (id: string) => {
    const found = API_EXPLORER_ENDPOINTS.find((endpoint) => endpoint.id === id);
    if (found === undefined) throw new Error(`分组树返回了未知端点 ${id}`);
    window.getSelection()?.removeAllRanges();
    setSelected(found);
    setCopied(false);
  };

  /**
   * 先在页面示例块上建立选区，再让浏览器执行复制。
   * 标准 Clipboard API 只在 secure context 提供，用户实测该环境下不可用；
   * 选区在复制前建立且保留，浏览器拒绝自动复制时可直接按 Ctrl / Cmd + C。
   */
  const copyExample = () => {
    const block = curlRef.current;
    if (block === null) throw new Error("请求示例代码块未挂载");
    const selection = window.getSelection();
    if (selection === null) throw new Error("浏览器未提供 Selection API");
    const range = document.createRange();
    range.selectNodeContents(block);
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand("copy")) {
      showToast(labels.copyFailed, "warning");
      return;
    }
    setCopied(true);
    showToast(labels.copied, "success");
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <AdminTreeNavLayout
      nav={
        <AdminGroupTree
          expandedKeys={expandedKeys}
          groups={groups}
          onSelectLeaf={selectLeaf}
          onToggleGroup={toggleGroup}
          root={{label: labels.treeRoot, count: API_EXPLORER_ENDPOINTS.length}}
          selectedLeafId={selected.id}
        />
      }
    >
      <div className="grid gap-6">
        <AdminSectionCard description={selected.path} title={selected.summary}>
          <dl className={DEFINITION_LIST_CLASS}>
            <DetailRow label={`${labels.method} / ${labels.path}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn(CODE_CLASS, "font-semibold")}>
                  {selected.method}
                </span>
                <code className="break-all font-mono text-xs text-foreground">
                  {selected.path}
                </code>
              </div>
            </DetailRow>

            <DetailRow label={labels.summary}>{selected.summary}</DetailRow>

            <DetailRow label={labels.auth}>
              {labels.authKinds[selected.auth]}
            </DetailRow>

            <DetailRow label={labels.permission}>
              {selectedCodes.length === 0 ? (
                <span className="text-muted-foreground">
                  {selected.auth === "self"
                    ? labels.permissionSelf
                    : labels.permissionNone}
                </span>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {selectedCodes.map((code) => (
                    <code className={CODE_CLASS} key={code}>{code}</code>
                  ))}
                  {selectedCodes.length > 1 && (
                    <span className="text-xs text-muted-foreground">
                      {labels.permissionAnyOf}
                    </span>
                  )}
                </div>
              )}
            </DetailRow>

            <DetailRow label={labels.envelope}>
              {selected.envelope === "legacy"
                ? labels.envelopeLegacy
                : labels.envelopePlain}
            </DetailRow>

            {(selected.headAlias === true || hasApiExplorerVersionGate(selected)) && (
              <DetailRow label={labels.notes}>
                <div className="flex flex-wrap gap-2">
                  {selected.headAlias === true && (
                    <span className={CODE_CLASS}>{labels.headAlias}</span>
                  )}
                  {hasApiExplorerVersionGate(selected) && (
                    <span className={CODE_CLASS}>{labels.versionGate}</span>
                  )}
                </div>
              </DetailRow>
            )}

            <DetailRow label={labels.sourceFile}>
              <code className="break-all font-mono text-xs text-muted-foreground">
                {selected.sourceFile}
              </code>
            </DetailRow>
          </dl>
        </AdminSectionCard>

        <AdminSectionCard
          description={selected.path}
          title={labels.parameters}
        >
          <div className="grid gap-3">
            <p className={CARD_NOTE_CLASS}>{labels.placeholderNote}</p>
            {selectedParams.length === 0 ? (
              <p className="text-sm text-muted-foreground">{labels.paramsNone}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 font-medium">{labels.paramName}</th>
                      <th className="px-4 py-2 font-medium">{labels.paramLocation}</th>
                      <th className="px-4 py-2 font-medium">{labels.paramRequired}</th>
                      <th className="px-4 py-2 font-medium">{labels.paramExample}</th>
                      <th className="px-4 py-2 font-medium">{labels.paramNote}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedParams.map((param) => (
                      <tr className="border-t align-top" key={`${param.in}-${param.name}`}>
                        <td className="px-4 py-2">
                          <code className={CODE_CLASS}>{param.name}</code>
                        </td>
                        <td className="px-4 py-2 text-xs text-muted-foreground">
                          {labels.paramKinds[param.in]}
                        </td>
                        <td className="px-4 py-2 text-xs">
                          {labels.required[param.required]}
                        </td>
                        <td className="px-4 py-2">
                          <code className="break-all font-mono text-xs text-foreground">
                            {param.example}
                          </code>
                        </td>
                        <td className="px-4 py-2 text-xs text-muted-foreground">
                          {param.note}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </AdminSectionCard>

        <AdminSectionCard
          action={
            <Button
              onClick={copyExample}
              size="sm"
              type="button"
              variant="outline"
            >
              {copied
                ? <CheckIcon aria-hidden="true" />
                : <CopyIcon aria-hidden="true" />}
              {copied ? labels.copied : labels.copyExample}
            </Button>
          }
          description={selected.path}
          title={labels.example}
        >
          <div className="grid gap-4">
            <section className="grid gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                {labels.example}
              </h3>
              <pre className={PRE_CLASS} ref={curlRef}>{selectedCurl}</pre>
            </section>
            <section className="grid gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                {labels.responseExample}
              </h3>
              <pre className={PRE_CLASS}>{selectedResponse}</pre>
            </section>
            {selectedError !== null && (
              <section className="grid gap-2">
                <p className={CARD_NOTE_CLASS}>{labels.errorResponseNote}</p>
                <pre className={PRE_CLASS}>{selectedError}</pre>
              </section>
            )}
            <div className="grid gap-1 text-xs text-muted-foreground">
              {selected.exampleNote !== undefined && <p>{selected.exampleNote}</p>}
              {selected.envelope === "legacy" && <p>{labels.legacyEnvelopeNote}</p>}
            </div>
          </div>
        </AdminSectionCard>
      </div>
    </AdminTreeNavLayout>
  );
}
