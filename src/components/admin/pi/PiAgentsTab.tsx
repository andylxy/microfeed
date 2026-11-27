/**
 * Pi 助手 · Agent 管理 tab（ADR-0096；ADR-0098 加「设为默认」；ADR-0099 默认行可编辑）。
 *
 * 全站共享的 agent 预设由超管配置：人设 + 工具勾选 + 启停。普通用户进不了本页
 * （read 码在 astro 层挡），写操作按 canManage prop 显隐，端点仍走 manage 码守卫。
 * 可用工具清单来自 list 响应的 availableTools（server 名单是唯一真源），前端
 * 不复制一份白名单，也不展示工具内部实现。
 *
 * 默认助手是一条真实预设行（迁移 0222 建），本页与普通行同等对待：人设、描述、
 * 工具都能改；只是不渲染停用与删除按钮（端点也拒绝），避免默认指向一条不可用行。
 */

import {useCallback, useEffect, useMemo, useState} from "react";

import {Plus, Server, Star} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import {AdminGroupCategoryNav} from "@/components/admin/shared/AdminGroupCategoryNav";
import type {AdminTreeGroup} from "@/components/admin/shared/AdminGroupTree";
import {AdminTreeNavLayout} from "@/components/admin/shared/AdminTreeNavLayout";
import {AdminTreeSearchInput} from "@/components/admin/shared/AdminTreeSearchInput";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {PageHeader} from "@/components/ui/page-header";
import {Textarea} from "@/components/ui/textarea";
import {ADMIN_URLS} from "@/shared/StringUtils";
import type {PiAgentPreset, PiToolCategory} from "@/shared/Pi";
import {formatPiTime, readErrorMessage} from "./piFormat";

/** 可勾选的对话工具：name/description/category 从 server 下发，与 tools 页同一真源。 */
interface AvailableTool {
  name: string;
  description: string;
  category: PiToolCategory;
}

interface AgentsResponse {
  entries: PiAgentPreset[];
  availableTools: AvailableTool[];
  /** 分类的规范顺序（server 取 `PI_TOOL_CATEGORIES` 的 key 序）。 */
  categoryOrder: PiToolCategory[];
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

/**
 * 工具选择区的搜索框是否渲染。用户 2026-11-26 要求「搜索也隐藏」，口径是隐藏、
 * 逻辑保留。
 *
 * 置 false 时输入框不渲染，关键词 state、清空逻辑与过滤分支全部保留，翻回 true
 * 即恢复；关键词保持空串，左右两栏的渲染都不受影响。
 */
const TOOL_SEARCH_VISIBLE: boolean = false;

/**
 * 新建 / 编辑弹层的尺寸（经 `AdminDialog.contentClassName` 与默认值合并）：宽按视口
 * 70%，高度上限沿用 `100vh-2rem`。
 *
 * `AdminDialog` 默认带 `sm:max-w-lg lg:max-w-xl`，而 tailwind-merge 只去重「同断点」
 * 的同类 class，所以只给基线 `max-w-[70vw]` 会被 `lg:max-w-xl` 盖掉、退回固定宽度。
 * 必须把 `sm:` / `lg:` 两个断点一起给，70% 才在所有宽度真正生效（与 `BookChapterApp`
 * 的正文弹层同法）。
 *
 * `flex` / `p-0` / `overflow-hidden` 维持原样：标题栏与底部按钮固定，中间内容区自行
 * 滚动；宽度加大后工具区的两栏在 `lg` 起并排、窄屏上下堆叠。
 */
const AGENT_DIALOG_CONTENT_CLASS =
  "flex max-h-[calc(100vh-2rem)] w-[70vw] max-w-[70vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[70vw] lg:max-w-[70vw]";

/**
 * 工具里实际出现的分类，按 server 下发的规范顺序排；不在顺序表里的分类（真源漂移的
 * 兜底）追加末尾。左栏分类行按这份顺序渲染。
 */
function orderedCategories(tools: AvailableTool[], categoryOrder: PiToolCategory[]): PiToolCategory[] {
  const present = [...new Set(tools.map((tool) => tool.category))];
  const ordered = categoryOrder.filter((key) => present.includes(key));
  return [...ordered, ...present.filter((key) => !ordered.includes(key))];
}

export function PiAgentsTab({canManage}: {canManage: boolean}) {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiAgentPreset[]>([]);
  const [availableTools, setAvailableTools] = useState<AvailableTool[]>([]);
  const [categoryOrder, setCategoryOrder] = useState<PiToolCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  /**
   * 工具选择区：左栏当前选中的分类，同时决定右栏渲染哪个分类的成员。
   * `null` = 用户还没点任何分类，右栏保持空态（默认不加载）。
   */
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  /** 工具筛选关键词。搜索框当前不展示（见 `TOOL_SEARCH_VISIBLE`），state 保留。 */
  const [toolSearch, setToolSearch] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiAgents(), {cache: "no-store"});
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      const data = (await res.json()) as AgentsResponse;
      setEntries(data.entries);
      setAvailableTools(data.availableTools);
      setCategoryOrder(data.categoryOrder ?? []);
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * 打开弹窗时清空工具选择区的导航态：不预选任何分类，右栏保持空态直到用户点选。
   * 用户 2026-11-26：右栏默认不加载，点哪个分类才渲染哪个分类的成员。
   */
  const resetToolNav = () => {
    setActiveCategory(null);
    setToolSearch("");
  };

  const openCreate = () => {
    // 新建从空工具集开始：勾选是最小权限动作，预填全量会让写库工具被顺手带上。
    setForm(EMPTY_FORM);
    resetToolNav();
    setDialogOpen(true);
  };

  const openEdit = (preset: PiAgentPreset) => {
    setForm({
      id: preset.id,
      name: preset.name,
      description: preset.description,
      instructions: preset.instructions,
      toolNames: [...preset.toolNames],
    });
    resetToolNav();
    setDialogOpen(true);
  };

  /**
   * 左栏分组：按 server 下发的规范顺序排分类；分组徽标显示「该分类已勾 / 总数」，
   * 让超管不必逐个点开就知道各分类的勾选进度。
   *
   * 搜索框不渲染（`TOOL_SEARCH_VISIBLE` 为 false）时关键词恒为空串，`searchActive`
   * 恒为 false，过滤整条链随之不生效；把开关翻回 true 后过滤立即恢复。
   */
  const searchActive = toolSearch.trim().length > 0;
  const searchQuery = toolSearch.trim().toLowerCase();

  const categoryLabel = useCallback(
    (key: string) => t(`pi.tools.category.${key}`),
    [t],
  );

  const matchesSearch = useCallback(
    (tool: AvailableTool) =>
      !searchActive ||
      tool.name.toLowerCase().includes(searchQuery) ||
      tool.description.toLowerCase().includes(searchQuery),
    [searchActive, searchQuery],
  );

  const treeGroups = useMemo((): AdminTreeGroup[] => {
    return orderedCategories(availableTools, categoryOrder).map((key) => {
      const members = availableTools.filter(
        (tool) => tool.category === key && matchesSearch(tool),
      );
      return {
        key,
        label: categoryLabel(key),
        count: members.length,
        leaves: members.map((tool) => ({
          id: tool.name,
          label: tool.name,
          description: tool.description,
        })),
      };
    }).filter((group) => !searchActive || group.leaves.length > 0);
  }, [availableTools, categoryOrder, categoryLabel, matchesSearch, searchActive]);

  const toggleTool = (name: string) => {
    setForm((current) => ({
      ...current,
      toolNames: current.toolNames.includes(name)
        ? current.toolNames.filter((tool) => tool !== name)
        : [...current.toolNames, name],
    }));
  };

  /**
   * 点左栏分类 = 高亮它，右栏切换为渲染该分类的成员。
   *
   * 再点同一分类不再取消（右栏保持该分类），避免多点一下就把右栏退回空态。
   */
  const selectCategory = (key: string) => {
    setActiveCategory(key);
  };

  /**
   * 右栏当前要渲染的分类。默认 `null`（用户未点选）→ 右栏空态，不预加载。
   * 用户 2026-11-26 要求：右栏加数据，默认不加载，只有点选分组才加载该分组的数据。
   */
  const activeGroup = useMemo(
    () => treeGroups.find((group) => group.key === activeCategory) ?? null,
    [treeGroups, activeCategory],
  );

  /**
   * 按分组全选 / 取消全选：只增删该组成员的 id，其它分类已选项原样保留。
   */
  const toggleGroupAll = (group: AdminTreeGroup, next: boolean) => {
    const ids = group.leaves.map((leaf) => leaf.id);
    setForm((current) => ({
      ...current,
      toolNames: next
        ? [...new Set([...current.toolNames, ...ids])]
        : current.toolNames.filter((name) => !ids.includes(name)),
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
              key={preset.id}
              className="border-border bg-card flex items-start justify-between gap-4 rounded-lg border p-4"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{preset.name}</span>
                  {preset.isDefault ? (
                    <Badge tone="success">{t("pi.agents.currentDefault")}</Badge>
                  ) : (
                    <Badge tone={preset.enabled ? "success" : "neutral"}>
                      {t(preset.enabled ? "pi.agents.statusEnabled" : "pi.agents.statusDisabled")}
                    </Badge>
                  )}
                </div>
                {preset.description && (
                  <p className="text-muted-foreground mt-1 text-sm">{preset.description}</p>
                )}
                <p className="text-muted-foreground mt-1 text-xs">
                  {t("pi.agents.toolCount", {count: preset.toolNames.length})}
                  {" · "}
                  {formatPiTime(preset.updatedAt)}
                </p>
                {preset.isDefault && (
                  <p className="text-muted-foreground mt-1 text-xs">
                    {t("pi.agents.defaultLocked")}
                  </p>
                )}
              </div>
              {canManage && (
                <div className="flex shrink-0 gap-2">
                  <Button variant="outline" size="sm" onClick={() => openEdit(preset)}>
                    {t("pi.agents.edit")}
                  </Button>
                  {!preset.isDefault && (
                    <>
                      <Button variant="outline" size="sm" onClick={() => void setAsDefault(preset)}>
                        <Star className="size-3.5" />
                        {t("pi.agents.setDefault")}
                      </Button>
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
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <AdminDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={t(form.id ? "pi.agents.edit" : "pi.agents.create")}
        contentClassName={AGENT_DIALOG_CONTENT_CLASS}
        headerClassName="shrink-0 px-5 pt-5"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div>
            <label className="mb-1 block text-sm font-medium">{t("pi.agents.name")}</label>
            <Input
              value={form.name}
              onChange={(event) => setForm({...form, name: event.target.value})}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">{t("pi.agents.description")}</label>
            <Input
              value={form.description}
              onChange={(event) => setForm({...form, description: event.target.value})}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">{t("pi.agents.instructions")}</label>
            <p className="text-muted-foreground mb-1 text-xs">{t("pi.agents.instructionsHint")}</p>
            <Textarea
              rows={8}
              value={form.instructions}
              onChange={(event) => setForm({...form, instructions: event.target.value})}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">{t("pi.agents.tools")}</label>
            <p className="text-muted-foreground mb-2 text-xs">{t("pi.agents.toolsHint")}</p>
            {availableTools.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("pi.agents.toolsEmpty")}</p>
            ) : (
              <AdminTreeNavLayout
                nav={
                  <div className="flex flex-col gap-2">
                    {/* 搜索框隐藏、逻辑保留：state 与过滤分支全在，翻开关即恢复渲染。 */}
                    {TOOL_SEARCH_VISIBLE && (
                      <AdminTreeSearchInput
                        ariaLabel={t("pi.tools.searchAria")}
                        onValueChange={setToolSearch}
                        placeholder={t("pi.tools.searchPlaceholder")}
                        value={toolSearch}
                      />
                    )}
                    <AdminGroupCategoryNav
                      activeKey={activeCategory}
                      badgeOf={(key) => {
                        const group = treeGroups.find((entry) => entry.key === key);
                        const total = group?.leaves.length ?? 0;
                        const picked = group?.leaves.filter((leaf) =>
                          form.toolNames.includes(leaf.id)).length ?? 0;
                        return t("pi.agents.groupSelected", {selected: picked, total});
                      }}
                      items={treeGroups.map((group) => ({
                        key: group.key,
                        label: group.label,
                      }))}
                      onSelect={selectCategory}
                      root={{
                        label: t("pi.tools.rootLabel"),
                        count: availableTools.length,
                      }}
                    />
                  </div>
                }
              >
                <ToolPickerGroup
                  group={activeGroup}
                  onToggle={toggleTool}
                  onToggleGroupAll={toggleGroupAll}
                  selectedNames={form.toolNames}
                />
              </AdminTreeNavLayout>
            )}
          </div>
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t bg-popover px-5 py-3">
          <Button variant="outline" onClick={() => setDialogOpen(false)}>
            {t("pi.agents.cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {t("pi.agents.save")}
          </Button>
        </div>
      </AdminDialog>
    </>
  );
}

interface ToolMemberRowProps {
  checked: boolean;
  name: string;
  description?: string;
  onToggle: (name: string) => void;
}

/**
 * 一个可勾选的工具行：复选框 + 等宽字体工具名 + 说明。
 *
 * 右栏每个分类的成员都用这一个行组件渲染，样式只维护一处。
 */
function ToolMemberRow({checked, name, description, onToggle}: ToolMemberRowProps) {
  return (
    <label className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
      <input
        checked={checked}
        className="mt-0.5"
        onChange={() => onToggle(name)}
        type="checkbox"
      />
      <span className="min-w-0">
        <span className="block truncate font-mono text-xs">{name}</span>
        {!!description && (
          <span className="text-muted-foreground mt-0.5 block text-xs">
            {description}
          </span>
        )}
      </span>
    </label>
  );
}

interface ToolPickerGroupProps {
  /** 左栏当前选中的分类；`null` 表示用户还没点任何分类，右栏渲染空态。 */
  group: AdminTreeGroup | null;
  selectedNames: string[];
  onToggle: (name: string) => void;
  onToggleGroupAll: (group: AdminTreeGroup, next: boolean) => void;
}

/**
 * 工具勾选区右栏：只渲染左栏当前选中的那一个分类的成员。
 *
 * 默认不加载——用户没点分类时 `group` 为 `null`，这里只出引导文案；点了才铺该分类的
 * 成员。页面上五个分类一共二十来个工具，一次性全铺会让右栏变成一长条，且用户得靠
 * 滚动找自己关心的那一段。节标题带「已选 N / M」与按分组全选动作：成员多时逐条点
 * 成本随数量线性上升，而按分组批量把风险限制在单个分类内（不会一键给满全部工具）。
 */
function ToolPickerGroup({
  group,
  selectedNames,
  onToggle,
  onToggleGroupAll,
}: ToolPickerGroupProps) {
  const {t} = useTranslation();
  if (!group) {
    return (
      <p className="text-muted-foreground px-2 py-6 text-sm">
        {t("pi.agents.selectCategory")}
      </p>
    );
  }
  if (group.leaves.length === 0) {
    return (
      <p className="text-muted-foreground px-2 py-6 text-sm">
        {t("pi.tools.emptyCategory")}
      </p>
    );
  }
  const picked = group.leaves.filter((leaf) => selectedNames.includes(leaf.id)).length;
  const allPicked = picked === group.leaves.length;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 border-b pb-1">
        <span className="text-sm font-medium">{group.label}</span>
        <span className="flex items-center gap-2">
          <span className="text-muted-foreground text-xs">
            {t("pi.agents.groupSelected", {
              selected: picked,
              total: group.leaves.length,
            })}
          </span>
          <Button
            onClick={() => onToggleGroupAll(group, !allPicked)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t(allPicked ? "pi.agents.groupClearAll" : "pi.agents.groupSelectAll")}
          </Button>
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        {group.leaves.map((leaf) => (
          <ToolMemberRow
            checked={selectedNames.includes(leaf.id)}
            key={leaf.id}
            name={leaf.id}
            description={leaf.description}
            onToggle={onToggle}
          />
        ))}
      </div>
    </div>
  );
}
