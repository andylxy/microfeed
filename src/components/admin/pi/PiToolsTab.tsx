/**
 * Pi 工具管理独立页（用户 2026-11-26 全局启用；同日改分组树按分类加载）。
 *
 * 工具是全站系统级配置：禁用后不进 registry，所有 agent（含默认助手）都见不到。本页
 * 只管这一份全局启用，与「每条 agent 预设勾工具子集」职责分离——预设决定某 agent 用哪些，
 * 本页决定全站有没有。
 *
 * 布局参照 `/admin/ming-ci/` 范式：`AdminTreeNavLayout` 左右双栏，左栏 `AdminGroupTree`
 * 按 `PI_TOOL_CATEGORIES`（5 类）分组导航 + `AdminTreeSearchInput` 过滤，右栏是被选中
 * 工具的详情（name + description + 启停开关）。分类是代码组织事实（与工具子目录对应），
 * 由 GET 端点随每条工具下发 `category`，本页不硬编码工具→分类映射。
 *
 * 读走 `GET /ajax/pi/tools`（22 个对话工具 name+description+category+启停位），写走
 * `PATCH /ajax/pi/tools/[name]/toggle`，两者同守 agents 码。写操作按 canManage prop 显隐，
 * 端点仍走 manage 码二次鉴权。
 *
 * `timeNow` 锁定常开不可禁（分叉③拍板）：共享底座把时间口径锚在它上，禁了会让底座文本
 * 「必须先调时间工具」自相矛盾。UI 上开关置灰 + 一行说明，后端同样拒禁（双保险）。
 */

import {useCallback, useEffect, useMemo, useState} from "react";

import {Wrench} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {AdminGroupTree, type AdminTreeGroup} from "@/components/admin/shared/AdminGroupTree";
import {AdminTreeNavLayout} from "@/components/admin/shared/AdminTreeNavLayout";
import {AdminTreeSearchInput} from "@/components/admin/shared/AdminTreeSearchInput";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {PageHeader} from "@/components/ui/page-header";
import {ADMIN_URLS} from "@/shared/StringUtils";
import {PI_TIME_TOOL_NAME, type PiToolCategory} from "@/shared/Pi";
import {readErrorMessage} from "./piFormat";

interface PiToolEntry {
  name: string;
  description: string;
  category: PiToolCategory;
  enabled: boolean;
  /** 该工具也在执行器白名单里：禁用只让对话助手见不到，不影响 cron 自动执行。 */
  sharedWithExecutor: boolean;
  /** ADR-0102：是否需要外部 key（真源 PI_TOOL_CONFIG_REQUIREMENTS）。 */
  needsKey: boolean;
  /** ADR-0102：密钥末四位提示（只回显，密文/明文不进响应）。 */
  apiKeyHint: string;
  /** ADR-0103：是否需要外置 url（真源 PI_TOOL_CONFIG_REQUIREMENTS）。 */
  needsUrl: boolean;
  /** ADR-0103：当前外置 url（明文可回显；空 = 工具内回落默认地址）。 */
  baseUrl: string;
  /** ADR-0103：整组 header 的声明强度（`required` 缺了工具不注册；`optional` 缺了照常跑）；null = 该工具不消费自定义头。 */
  headersMode: "optional" | "required" | null;
  /** ADR-0103：已配置请求头名字清单（只回显名字，值不进响应）。 */
  headersNames: string[];
  /**
   * ADR-0104：该工具有没有任何外部连接配置需求。false = 内部数据工具，详情页显示
   * 「无需连接配置」说明（22 个工具里 21 个是这种），让该栏有明确交代。
   */
  hasExternalConfig: boolean;
}

interface ToolsResponse {
  /** 分类的规范顺序（server 取 `PI_TOOL_CATEGORIES` 的 key 序），树按此排序。 */
  categoryOrder: PiToolCategory[];
  entries: PiToolEntry[];
}

/** 底座时间口径根基，锁定常开（与后端 togglePiToolHandler 拒禁双保险）。 */
const LOCKED_ALWAYS_ON = new Set([PI_TIME_TOOL_NAME]);

export function PiToolsTab({canManage}: {canManage: boolean}) {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiToolEntry[]>([]);
  /** 分类的规范顺序（server 下发），空数组时回落到 entries 到达顺序。 */
  const [categoryOrderState, setCategoryOrder] = useState<PiToolCategory[]>([]);
  const [busy, setBusy] = useState(false);
  const [treeSearch, setTreeSearch] = useState("");
  const searchActive = treeSearch.trim().length > 0;
  const searchQuery = treeSearch.trim().toLowerCase();
  /** 手风琴单展开：搜索态由派生逻辑展开全部命中组（见 treeGroups）。 */
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [selectedName, setSelectedName] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiTools(), {cache: "no-store"});
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      const data = (await res.json()) as ToolsResponse;
      setCategoryOrder(data.categoryOrder ?? []);
      setEntries(data.entries ?? []);
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * 切换启停：PATCH 单工具，下一次装配（新建 DO 实例）即生效，免部署。成功后不整表重拉
   * ——本地同步翻转该行 enabled，省一次请求（与底座页 save 同款取舍）。
   */
  const toggle = useCallback(async (tool: PiToolEntry) => {
    setBusy(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiToolToggle(tool.name), {
        method: "PATCH",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({enabled: !tool.enabled}),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      setEntries((current) =>
        current.map((entry) =>
          entry.name === tool.name ? {...entry, enabled: !entry.enabled} : entry,
        ),
      );
      showToast(t("common.updated"), "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }, [t]);

  /**
   * 连接配置写入的统一外壳（ADR-0102 / ADR-0103）：三个写端点同形——POST JSON、同权限码、
   * 失败回非 2xx + 错误文案、成功回 JSON。差别只在地址、body 与成功后要patch 哪一列，
   * 所以三个 save 都走这里，只有「提交什么、更新什么」两处各自写。
   */
  const postToolConfig = useCallback(async (
    toolName: string,
    url: string,
    body: unknown,
    patch: (entry: PiToolEntry, payload: Record<string, unknown>) => PiToolEntry,
  ): Promise<boolean> => {
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      const payload = (await res.json()) as Record<string, unknown>;
      setEntries((current) =>
        current.map((entry) => (entry.name === toolName ? patch(entry, payload) : entry)),
      );
      showToast(t("common.updated"), "success");
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
      return false;
    } finally {
      setBusy(false);
    }
  }, [t]);

  /**
   * 写密钥（ADR-0102）：POST 明文，handler 收即加密，库只留密文 + 末四位。hint 取服务端
   * 回的那一份（`providerKeyHint` 是唯一真源，前端不另算一遍），随后清空输入框——
   * 明文不留在组件状态。留空由按钮禁用拦，后端再校验一次。
   */
  const saveKey = useCallback(
    (tool: PiToolEntry, apiKey: string): Promise<boolean> => {
      if (apiKey.trim() === "") return Promise.resolve(false);
      return postToolConfig(
        tool.name,
        ADMIN_URLS.ajaxPiToolKey(tool.name),
        {apiKey: apiKey.trim()},
        (entry, payload) => ({...entry, apiKeyHint: String(payload.hint)}),
      );
    },
    [postToolConfig],
  );

  /**
   * 写外置 url（ADR-0103）：POST 明文，handler 收即 https 校验入库（明文列）。成功本地
   * 更新 baseUrl 并清空输入框。非 https 由后端 400 拦，这里不重复校验。
   */
  const saveUrl = useCallback(
    (tool: PiToolEntry, url: string): Promise<boolean> => {
      if (url.trim() === "") return Promise.resolve(false);
      return postToolConfig(
        tool.name,
        ADMIN_URLS.ajaxPiToolUrl(tool.name),
        {url: url.trim()},
        (entry) => ({...entry, baseUrl: url.trim()}),
      );
    },
    [postToolConfig],
  );

  /**
   * 写自定义请求头（ADR-0103）：POST `{headers, remove}`，值 handler 收即加密入库。
   * 合并写——没提交的名字服务端原样保留，删除走 `remove`。名字清单取服务端回的那一份。
   */
  const saveHeaders = useCallback(
    (tool: PiToolEntry, headers: Record<string, string>, remove: string[]): Promise<boolean> =>
      postToolConfig(
        tool.name,
        ADMIN_URLS.ajaxPiToolHeaders(tool.name),
        {headers, remove},
        (entry, payload) => ({...entry, headersNames: payload.headersNames as string[]}),
      ),
    [postToolConfig],
  );

  /**
   * 分类键的排序：以 server 下发的规范顺序（`PI_TOOL_CATEGORIES` 的 key 序）为准，
   * 把 entries 里实际出现的分类按该顺序排；任何不在规范顺序里的分类（真源漂移的兜底）
   * 追加到末尾，绝不因顺序表缺项而漏掉一整组工具。
   */
  const categoryOrder = useMemo(() => {
    const present = [...new Set(entries.map((entry) => entry.category))];
    const ordered = categoryOrderState.filter((key) => present.includes(key));
    return [...ordered, ...present.filter((key) => !ordered.includes(key))];
  }, [entries, categoryOrderState]);

  const categoryLabel = useCallback(
    (key: string) => t(`pi.tools.category.${key}`),
    [t],
  );

  /**
   * 左栏树：按分类分组，叶子 = 该类下的工具。搜索态只留 name/description 命中的叶子，
   * 并展开全部命中组（覆盖手风琴的单展开位）；非搜索态给全量组、只展开 `expandedKey`。
   * 计数 `count` = 该组当前可见叶子数（搜索态随之变化）。
   */
  const treeGroups = useMemo((): AdminTreeGroup[] => {
    return categoryOrder.map((category) => {
      const members = entries.filter((entry) => entry.category === category);
      const leaves = members.filter(
        (entry) =>
          !searchActive ||
          entry.name.toLowerCase().includes(searchQuery) ||
          entry.description.toLowerCase().includes(searchQuery),
      );
      return {
        key: category,
        label: categoryLabel(category),
        count: leaves.length,
        leaves: leaves.map((entry) => ({
          id: entry.name,
          label: entry.name,
          description: entry.description,
        })),
      };
    }).filter((group) => !searchActive || group.leaves.length > 0);
  }, [entries, categoryOrder, searchActive, searchQuery, categoryLabel]);

  /** 树的合成根「全部工具」：不参与过滤的总览行，计数 = 全量 22。 */
  const root = useMemo(
    () => ({label: t("pi.tools.rootLabel"), count: entries.length}),
    [t, entries.length],
  );

  const selected = entries.find((entry) => entry.name === selectedName) ?? null;

  /** 点分组头：手风琴单展开/收起，只切展开态、不选中任何工具（与 ming-ci 同款）。 */
  const toggleGroup = (key: string) => {
    setExpandedKey(expandedKey === key ? null : key);
  };

  /** 点工具叶子：选中它，右栏出详情；顺手展开它所属的组，让选中项可见。 */
  const selectTool = (name: string) => {
    setSelectedName(name);
    const owner = entries.find((entry) => entry.name === name)?.category;
    if (owner) setExpandedKey(owner);
  };

  return (
    <div className="flex w-full flex-col gap-5 px-4 py-8 md:px-8">
      <PageHeader
        title={t("pageTitle.piTools")}
        description={t("pi.tools.hint")}
      />

      {/* 工具是全局的，禁用后所有 agent 都见不到；与「每条 agent 预设」分页管理，职责不混。 */}
      {entries.length === 0 ? (
        <EmptyState icon={<Wrench />} title={t("pi.tools.empty")} />
      ) : (
        <AdminTreeNavLayout
          nav={
            <div className="flex flex-col gap-2">
              <AdminTreeSearchInput
                ariaLabel={t("pi.tools.searchAria")}
                onValueChange={setTreeSearch}
                placeholder={t("pi.tools.searchPlaceholder")}
                value={treeSearch}
              />
              <AdminGroupTree
                emptyLeafText={t("pi.tools.emptyCategory")}
                emptyTreeText={t("pi.tools.searchEmpty")}
                expandedKeys={
                  searchActive
                    ? treeGroups.map((group) => group.key)
                    : expandedKey
                      ? [expandedKey]
                      : []
                }
                groups={treeGroups}
                onSelectLeaf={selectTool}
                onToggleGroup={toggleGroup}
                root={root}
                selectedLeafId={selectedName}
              />
            </div>
          }
        >
          {selected == null ? (
            <EmptyState
              description={t("pi.tools.selectHint")}
              icon={<Wrench />}
              title={t("pi.tools.selectTitle")}
            />
          ) : (
            <ToolDetail
              // 按工具名重建组件：切换工具时把 key/url/header 草稿一起丢掉，避免把 A 工具
              // 输入到一半的明文（url、header 值）留在 B 工具的表单里被误提交。
              key={selected.name}
              busy={busy}
              canManage={canManage}
              categoryLabel={categoryLabel(selected.category)}
              onSaveKey={(apiKey) => saveKey(selected, apiKey)}
              onSaveUrl={(url) => saveUrl(selected, url)}
              onSaveHeaders={(headers, remove) => saveHeaders(selected, headers, remove)}
              onToggle={() => void toggle(selected)}
              sharedWithExecutor={selected.sharedWithExecutor}
              tool={selected}
            />
          )}
        </AdminTreeNavLayout>
      )}
    </div>
  );
}

interface ToolDetailProps {
  tool: PiToolEntry;
  categoryLabel: string;
  canManage: boolean;
  busy: boolean;
  onToggle: () => void;
  onSaveKey: (apiKey: string) => Promise<boolean>;
  onSaveUrl: (url: string) => Promise<boolean>;
  onSaveHeaders: (headers: Record<string, string>, remove: string[]) => Promise<boolean>;
  sharedWithExecutor: boolean;
}

/**
 * 右栏详情：分类 + 启停徽章 + 常开徽章 + 描述 + 执行器说明（共享工具）+ 启停开关。
 *
 * `sharedWithExecutor` 工具（timeNow/taskList/writeTask/writeTaskComplete）也在 cron
 * 执行器白名单里，禁用只让对话助手见不到、不影响自动执行——显式提示避免超管误判。
 */
function ToolDetail({tool, categoryLabel, canManage, busy, onToggle, onSaveKey, onSaveUrl, onSaveHeaders, sharedWithExecutor}: ToolDetailProps) {
  const {t} = useTranslation();
  const locked = LOCKED_ALWAYS_ON.has(tool.name);
  /** ADR-0102：明文只在输入框与提交那一刻存在，提交成功后清空，不留组件状态。 */
  const [keyDraft, setKeyDraft] = useState("");
  const submitKey = async () => {
    if (await onSaveKey(keyDraft)) setKeyDraft("");
  };
  /** ADR-0103：url 草稿 + 提交后清空。 */
  const [urlDraft, setUrlDraft] = useState("");
  const submitUrl = async () => {
    if (await onSaveUrl(urlDraft)) setUrlDraft("");
  };
  /**
   * ADR-0103：header 编辑用临时键值对（名字/值各一输入）。
   *
   * 初始值把库里**已配置的名字**铺进来、值留空：写了值的行才进提交体，留空的行服务端
   * 原样保留（写端点是合并语义）。这样「只想加一个新头」不会把原有的头删掉，而「要改
   * 某个头的值」只需在该行重填。删行走 `remove` 列表。
   */
  const [headerList, setHeaderList] = useState<{name: string; value: string; existing: boolean}[]>(
    () => tool.headersNames.map((name) => ({name, value: "", existing: true})),
  );
  /** 已配置但本次要删掉的名字；表单独列，提交时才与服务端已存的那组对上。 */
  const [headerRemove, setHeaderRemove] = useState<string[]>([]);
  const [headerDraft, setHeaderDraft] = useState<{name: string; value: string}>({name: "", value: ""});
  const addHeader = () => {
    const name = headerDraft.name.trim();
    const value = headerDraft.value;
    if (name === "" || value === "") return;
    setHeaderList((current) => [
      ...current.filter((h) => h.name !== name),
      // 同名重填是「改值」：`existing` 必须沿用原行的标记。丢掉它会让库里已有的头被标成
      // 「本次新增」，之后点 × 不进 `remove` 列表，界面显示已删、库里仍留着。
      {name, value, existing: current.some((h) => h.name === name && h.existing)},
    ]);
    setHeaderDraft({name: "", value: ""});
  };
  const removeHeader = (row: {name: string; existing: boolean}) => {
    setHeaderList((current) => current.filter((h) => h.name !== row.name));
    if (row.existing) setHeaderRemove((current) => [...current, row.name]);
  };
  /** 有值要写或要删才允许提交：两者都空时服务端会 400（无操作）。 */
  const headersDirty =
    headerRemove.length > 0 || headerList.some((h) => h.value !== "");
  const submitHeaders = async () => {
    const headers = Object.fromEntries(
      headerList.filter((h) => h.value !== "").map((h) => [h.name, h.value]),
    );
    if (await onSaveHeaders(headers, headerRemove)) {
      // 值不回显：提交成功后落库的是「已有行 + 本次带值的行」，空值的新行（加了名字又清空值）
      // 压根没进请求体，直接丢掉；剩下的统一改回「已配置、值空」的占位。
      setHeaderList((current) =>
        current
          .filter((h) => h.existing || h.value !== "")
          .map((h) => ({name: h.name, value: "", existing: true})),
      );
      setHeaderRemove([]);
      setHeaderDraft({name: "", value: ""});
    }
  };
  return (
    <section className="flex flex-col gap-4 rounded-[14px] border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-base font-medium">{tool.name}</span>
        <Badge tone="neutral">{categoryLabel}</Badge>
        <Badge tone={tool.enabled ? "success" : "neutral"}>
          {tool.enabled ? t("pi.tools.statusEnabled") : t("pi.tools.statusDisabled")}
        </Badge>
        {locked && <Badge tone="accent">{t("pi.tools.lockedBadge")}</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">{tool.description}</p>
      {locked && (
        <p className="text-xs text-muted-foreground">{t("pi.tools.lockedHint")}</p>
      )}
      {sharedWithExecutor && (
        <p className="text-xs text-muted-foreground">{t("pi.tools.executorHint")}</p>
      )}
      {/*
        结构统一（用户 2026-11-27 明令）：22 个工具全部渲染同构的 key / url / headers
        输入位置，禁止按 `needsX` 条件隐藏。`needsX` 只表示工具源码是否消费该配置，
        用于标注「填写是否生效」，不再控制控件显示。
      */}
      <div className="grid gap-3 rounded-lg border bg-muted/30 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium">{t("pi.tools.configTitle")}</span>
          {!tool.hasExternalConfig && (
            <Badge tone="neutral">{t("pi.tools.configInternalBadge")}</Badge>
          )}
        </div>
        {!tool.hasExternalConfig && (
          <p className="text-xs text-muted-foreground">{t("pi.tools.configInternalHint")}</p>
        )}
        <div className="grid gap-1.5 rounded-md border bg-card p-2.5">
          <span className="text-xs font-medium">{t("pi.tools.keyLabel")}</span>
          <p className="text-xs text-muted-foreground">
            {t(tool.needsKey ? "pi.tools.keyHint" : "pi.tools.keyInternalHint")}
          </p>
          {tool.apiKeyHint && (
            <p className="text-xs text-muted-foreground">
              {t("pi.tools.keyKeepHint")} ({tool.apiKeyHint})
            </p>
          )}
          {canManage && (
            <div className="flex items-center gap-2">
              <Input
                type="password"
                autoComplete="off"
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                placeholder={t("pi.tools.keyPlaceholder")}
              />
              <Button
                disabled={busy || keyDraft.trim() === ""}
                onClick={() => void submitKey()}
                size="sm"
                type="button"
              >
                {t("pi.tools.keySave")}
              </Button>
            </div>
          )}
        </div>
        <div className="grid gap-1.5 rounded-md border bg-card p-2.5">
          <span className="text-xs font-medium">{t("pi.tools.urlLabel")}</span>
          <p className="text-xs text-muted-foreground">
            {t(tool.needsUrl ? "pi.tools.urlHint" : "pi.tools.urlInternalHint")}
          </p>
          {tool.baseUrl && (
            <p className="text-xs text-muted-foreground">
              {t("pi.tools.urlKeepHint")}: {tool.baseUrl}
            </p>
          )}
          {canManage && (
            <div className="flex items-center gap-2">
              <Input
                autoComplete="off"
                value={urlDraft}
                onChange={(e) => setUrlDraft(e.target.value)}
                placeholder={t("pi.tools.urlPlaceholder")}
              />
              <Button
                disabled={busy || urlDraft.trim() === ""}
                onClick={() => void submitUrl()}
                size="sm"
                type="button"
              >
                {t("pi.tools.urlSave")}
              </Button>
            </div>
          )}
        </div>
        <div className="grid gap-1.5 rounded-md border bg-card p-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium">{t("pi.tools.headersLabel")}</span>
            <Badge tone="neutral">
              {tool.headersMode === null
                ? t("pi.tools.headersUnusedBadge")
                : tool.headersMode === "required"
                  ? t("pi.tools.headersRequiredBadge")
                  : t("pi.tools.headersOptionalBadge")}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(tool.headersMode !== null ? "pi.tools.headersHint" : "pi.tools.headersInternalHint")}
          </p>
          {canManage && (
            <div className="grid gap-2">
              {headerList.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t("pi.tools.headersKeepValueHint")}
                </p>
              )}
              {headerList.map((header) => (
                <div key={header.name} className="flex items-center gap-2">
                  <span className="w-40 shrink-0 font-mono text-xs">{header.name}</span>
                  <Input
                    autoComplete="off"
                    value={header.value}
                    onChange={(e) =>
                      setHeaderList((current) =>
                        current.map((row) =>
                          row.name === header.name ? {...row, value: e.target.value} : row,
                        ),
                      )
                    }
                    placeholder={t("pi.tools.headersKeepValuePlaceholder")}
                  />
                  <Button
                    aria-label={`${t("pi.tools.headersRemove")} ${header.name}`}
                    onClick={() => removeHeader(header)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    ×
                  </Button>
                </div>
              ))}
              <div className="flex items-center gap-2">
                <Input
                  autoComplete="off"
                  value={headerDraft.name}
                  onChange={(e) => setHeaderDraft({...headerDraft, name: e.target.value})}
                  placeholder={t("pi.tools.headersPlaceholder")}
                />
                <Input
                  autoComplete="off"
                  value={headerDraft.value}
                  onChange={(e) => setHeaderDraft({...headerDraft, value: e.target.value})}
                  placeholder={t("pi.tools.headersValuePlaceholder")}
                />
                <Button
                  disabled={headerDraft.name.trim() === "" || headerDraft.value === ""}
                  onClick={addHeader}
                  size="sm"
                  type="button"
                >
                  {t("pi.tools.headersAdd")}
                </Button>
              </div>
              <div>
                <Button
                  disabled={busy || !headersDirty}
                  onClick={() => void submitHeaders()}
                  size="sm"
                  type="button"
                >
                  {t("pi.tools.headersSave")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
      {canManage && (
        <div className="flex items-center gap-2">
          <Button
            disabled={busy || locked}
            onClick={onToggle}
            size="sm"
            type="button"
            variant={tool.enabled ? "outline" : "default"}
          >
            {tool.enabled ? t("pi.tools.disable") : t("pi.tools.enable")}
          </Button>
        </div>
      )}
    </section>
  );
}
