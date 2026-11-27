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
 * 读走 `GET /ajax/pi/tools`（21 个对话工具 name+description+category+启停位），写走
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

  /** 树的合成根「全部工具」：不参与过滤的总览行，计数 = 全量 21。 */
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
              busy={busy}
              canManage={canManage}
              categoryLabel={categoryLabel(selected.category)}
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
  sharedWithExecutor: boolean;
}

/**
 * 右栏详情：分类 + 启停徽章 + 常开徽章 + 描述 + 执行器说明（共享工具）+ 启停开关。
 *
 * `sharedWithExecutor` 工具（timeNow/taskList/writeTask/writeTaskComplete）也在 cron
 * 执行器白名单里，禁用只让对话助手见不到、不影响自动执行——显式提示避免超管误判。
 */
function ToolDetail({tool, categoryLabel, canManage, busy, onToggle, sharedWithExecutor}: ToolDetailProps) {
  const {t} = useTranslation();
  const locked = LOCKED_ALWAYS_ON.has(tool.name);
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
