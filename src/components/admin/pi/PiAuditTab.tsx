/**
 * Pi 助手 · 审计日志（ADR-0077 D3 / ADR-0095）：只读追溯记录。
 *
 * 四件事：
 * 1. **管理员全量视图**（D2）——不按账号过滤，每行标操作人；`content:pi-audit:read`
 *    只授超管，全量读不越过闸门。
 * 2. **六维筛选 + 操作人**（D3）——记录类型 / 来源 / 操作类型 / 对象类型 / 日期区间 / 关键词。
 * 3. **只读**（D1）——回滚能力已退役，页面没有任何写操作；`flag=delete` 的 before
 *    是整行快照，照「复制原始数据」的输出可手工重建被删的规则。
 * 4. **人话日志形态**——每条渲染成「时间 · 动作 · 对象 · 变更明细」，字段差异按
 *    「名称 旧值 → 新值」逐行列出；原始 JSON 收进「查看原始数据」折叠层，
 *    默认不铺在页面上（工具名 / 表名 / 列名在展示层翻译成动作短语与中文对象名）。
 *
 * 翻页用 keyset（`written_at, id`），不用 offset —— 新写入会让 offset 错位。
 * 工具下拉的选项从已加载行里累积，不写死工具名清单（真源在 server/pi/tools.ts）。
 */

import {useCallback, useEffect, useMemo, useState} from "react";

import {ScrollText} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Badge, type BadgeTone} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {PageHeader} from "@/components/ui/page-header";
import {ADMIN_URLS} from "@/shared/StringUtils";
import {
  PI_ACTION_FLAGS,
  PI_ACTION_SOURCES,
  PI_AUDIT_TARGET_TABLES,
  type PiActionFlag,
  type PiActionLog,
  type PiActionSource,
} from "@/shared/Pi";
import {formatPiTime} from "./piFormat";

interface AuditResponse {
  entries: PiActionLog[];
}

const PAGE_SIZE = 50;
/** 输入类筛选的防抖窗口：每敲一个字都请求会把整表刷成流。 */
const DEBOUNCE_MS = 300;

const FLAG_LABELS: Record<PiActionFlag, string> = {
  normal: "pi.audit.flagNormal",
  supersede: "pi.audit.flagSupersede",
  delete: "pi.audit.flagDelete",
  cross_project: "pi.audit.flagCrossProject",
  rollback: "pi.audit.flagRollback",
};

const SOURCE_LABELS: Record<PiActionSource, string> = {
  agent: "pi.audit.sourceAgent",
  user: "pi.audit.sourceUser",
  cron: "pi.audit.sourceCron",
  rule: "pi.audit.sourceRule",
};

const FLAG_TONE: Record<PiActionFlag, BadgeTone> = {
  normal: "neutral",
  supersede: "warning",
  delete: "danger",
  cross_project: "warning",
  rollback: "accent",
};

/**
 * 工具名 → 动作短语的文案键。只做展示层翻译，不复制工具名单真源（真源在
 * `server/pi/tools.ts`）；新增写工具时在这里补一行，漏补也不会崩 —— 走 `toolUnknown` 兜底。
 */
const TOOL_ACTION_KEYS: Record<string, string> = {
  writeFact: "pi.audit.toolWriteFact",
  writeFactCorrect: "pi.audit.toolWriteFactCorrect",
  writeNote: "pi.audit.toolWriteNote",
  writeTask: "pi.audit.toolWriteTask",
  writeTaskUpdate: "pi.audit.toolWriteTaskUpdate",
  writeTaskComplete: "pi.audit.toolWriteTaskComplete",
  proposeRuleChange: "pi.audit.toolProposeRuleChange",
  proposeTaskComplete: "pi.audit.toolProposeTaskComplete",
  ruleAutoComplete: "pi.audit.toolRuleAutoComplete",
};

/**
 * 读类工具的识别：按动词尾巴判，不按前缀。读工具不进审计表，命中即当「查询」显示；
 * 按前缀判会把 `ruleAutoComplete` 这类写操作误认成查询。
 */
const READ_TOOL_PATTERN = /(^timeNow$|[Ss]earch$|[Gg]et[A-Z]|[Ll]ist$)/u;

const TARGET_LABEL_KEYS: Record<string, string> = {
  pi_fact: "pi.audit.targetFact",
  pi_note: "pi.audit.targetNote",
  pi_task: "pi.audit.targetTask",
  pi_rule: "pi.audit.targetRule",
};

/** 快照字段的展示名；未登记的列直接显示列名，不硬造翻译。 */
const FIELD_LABEL_KEYS: Record<string, string> = {
  content: "pi.audit.fieldContent",
  title: "pi.audit.fieldTitle",
  description: "pi.audit.fieldDescription",
  priority: "pi.audit.fieldPriority",
  due_at: "pi.audit.fieldDueAt",
  start_at: "pi.audit.fieldStartAt",
  status: "pi.audit.fieldStatus",
  next_run_at: "pi.audit.fieldNextRunAt",
  enabled: "pi.audit.fieldEnabled",
  cron_expr: "pi.audit.fieldCronExpr",
  action: "pi.audit.fieldAction",
  owner_user_id: "pi.audit.fieldOwnerUserId",
  completed_at: "pi.audit.fieldCompletedAt",
  created_at: "pi.audit.fieldCreatedAt",
  updated_at: "pi.audit.fieldUpdatedAt",
  project_key: "pi.audit.fieldProjectKey",
  task_type: "pi.audit.fieldTaskType",
  update_note: "pi.audit.fieldUpdateNote",
};

/** 日志行里单个值的截断长度：换行前读完一整句。 */
const VALUE_MAX = 80;

interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

/** 逐键比对前后快照，只留真正变化的键 —— 日志行只讲差异，不讲整行。 */
function changedFields(entry: PiActionLog): FieldChange[] {
  const before = parseMaybe(entry.beforeJson) as Record<string, unknown> | null;
  const after = parseMaybe(entry.afterJson) as Record<string, unknown> | null;
  if (!before || !after) return [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changes: FieldChange[] = [];
  for (const field of keys) {
    const from = before[field];
    const to = after[field];
    if (JSON.stringify(from) === JSON.stringify(to)) continue;
    changes.push({field, from, to});
  }
  return changes;
}

/** 新增/删除没有成对快照，取快照里第一个可读文本字段当标题摘要。 */
function headlineText(entry: PiActionLog): string {
  const raw = entry.flag === "delete" ? entry.beforeJson : entry.afterJson;
  const snapshot = parseMaybe(raw) as Record<string, unknown> | null;
  if (!snapshot) return "";
  for (const key of ["title", "content", "description"]) {
    const value = snapshot[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return "";
}

interface Filters {
  flag: string;
  source: string;
  tool: string;
  targetTable: string;
  owner: string;
  from: string;
  to: string;
  keyword: string;
}

const EMPTY_FILTERS: Filters = {
  flag: "", source: "", tool: "", targetTable: "", owner: "", from: "", to: "", keyword: "",
};

const FIELD_CLASS = "h-9 rounded-[10px] border border-input bg-background px-3 text-sm";

function buildQuery(filters: Filters, cursor?: PiActionLog): string {
  const params = new URLSearchParams({limit: String(PAGE_SIZE)});
  if (filters.flag) params.set("flag", filters.flag);
  if (filters.source) params.set("source", filters.source);
  if (filters.tool) params.set("tool", filters.tool);
  if (filters.targetTable) params.set("targetTable", filters.targetTable);
  if (filters.owner) params.set("ownerUserId", filters.owner);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.keyword) params.set("keyword", filters.keyword);
  if (cursor) {
    params.set("cursorWrittenAt", cursor.writtenAt);
    params.set("cursorId", cursor.id);
  }
  return `${ADMIN_URLS.ajaxPiAudit()}?${params.toString()}`;
}

/** 快照 JSON 美化展示；新增场景 `before` 为 null，显示占位。 */
function prettyJson(raw: string | null): string {
  return raw === null ? "—" : JSON.stringify(JSON.parse(raw), null, 2);
}

function parseMaybe(raw: string | null): unknown {
  return raw === null ? null : JSON.parse(raw);
}

/** 「复制 JSON」的载荷：键名沿用表列命名，照它就能重建行。 */
function recordText(entry: PiActionLog): string {
  return JSON.stringify({
    id: entry.id,
    ownerUserId: entry.ownerUserId,
    tool: entry.tool,
    targetTable: entry.targetTable,
    targetId: entry.targetId,
    source: entry.source,
    flag: entry.flag,
    writtenAt: entry.writtenAt,
    before: parseMaybe(entry.beforeJson),
    after: parseMaybe(entry.afterJson),
  }, null, 2);
}

/**
 * 写剪贴板，带非安全上下文兜底。`navigator.clipboard` 只在 HTTPS / localhost 存在，
 * 局域网 IP（如 http://192.168.x.x）下是 undefined，直接调用会抛错；
 * 这时退回隐藏 textarea + `execCommand("copy")`（已被废弃但仍受支持）。
 * 两条路都失败才抛，由调用方给「手动复制」提示。
 */
async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  // 移出可视区但保持可选中：display:none 会让 execCommand 失败。
  textarea.style.position = "fixed";
  textarea.style.top = "-1000px";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    const ok = document.execCommand("copy");
    if (!ok) throw new Error("execCommand copy returned false");
  } finally {
    textarea.remove();
  }
}

export function PiAuditTab() {
  const {t} = useTranslation();
  const [entries, setEntries] = useState<PiActionLog[]>([]);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [ownerDraft, setOwnerDraft] = useState("");
  const [keywordDraft, setKeywordDraft] = useState("");
  const [toolOptions, setToolOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [copiedId, setCopiedId] = useState("");
  /** 展开「查看原始数据」的记录 id；同一时刻只展开一条。 */
  const [expandedId, setExpandedId] = useState("");

  // 输入类筛选防抖进 filters；下拉与日期立即生效。
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((prev) => (
        prev.owner === ownerDraft && prev.keyword === keywordDraft
          ? prev
          : {...prev, owner: ownerDraft, keyword: keywordDraft}
      ));
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [ownerDraft, keywordDraft]);

  const fetchPage = useCallback(async (cursor?: PiActionLog) => {
    setLoading(true);
    try {
      const res = await fetch(buildQuery(filters, cursor), {cache: "no-store"});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const board = (await res.json()) as AuditResponse;
      const page = board.entries ?? [];
      setEntries((prev) => (cursor ? [...prev, ...page] : page));
      setHasMore(page.length === PAGE_SIZE);
      // 工具下拉的选项来自实际出现过的工具，避免前端维护第二份工具名清单。
      setToolOptions((prev) => {
        const merged = new Set(prev);
        for (const entry of page) merged.add(entry.tool);
        return merged.size === prev.length ? prev : [...merged].sort();
      });
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setLoading(false);
    }
  }, [filters, t]);

  useEffect(() => {
    void fetchPage();
  }, [fetchPage]);

  const patch = useCallback((key: keyof Filters, value: string) => {
    setFilters((prev) => {
      const next: Filters = {...prev};
      next[key] = value;
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    setOwnerDraft("");
    setKeywordDraft("");
    setFilters(EMPTY_FILTERS);
  }, []);

  const copyRecord = useCallback(async (entry: PiActionLog) => {
    const text = recordText(entry);
    try {
      await copyTextToClipboard(text);
      setCopiedId(entry.id);
      setTimeout(() => setCopiedId((prev) => (prev === entry.id ? "" : prev)), 1500);
    } catch {
      showToast(t("pi.audit.copyFailed"), "error");
    }
  }, [t]);

  const dirty = useMemo(
    () => Object.values(filters).some((value) => value !== ""),
    [filters],
  );

  // 展示层翻译：把开发者视角的名字换成普通用户能读懂的说法。
  const actionLabel = useCallback((tool: string) => {
    const key = TOOL_ACTION_KEYS[tool]
      ?? (READ_TOOL_PATTERN.test(tool) ? "pi.audit.toolRead" : "pi.audit.toolUnknown");
    return t(key);
  }, [t]);

  /** 是否已有人话说法；未登记的写工具要把原名一起给用户看，否则只看到「其他操作」。 */
  const hasActionWord = useCallback((tool: string) => (
    TOOL_ACTION_KEYS[tool] !== undefined || READ_TOOL_PATTERN.test(tool)
  ), []);

  const targetLabel = useCallback((table: string) => {
    const key = TARGET_LABEL_KEYS[table];
    return key ? t(key) : table;
  }, [t]);

  const fieldLabel = useCallback((field: string) => {
    const key = FIELD_LABEL_KEYS[field];
    return key ? t(key) : field;
  }, [t]);

  const valueText = useCallback((value: unknown) => {
    if (value === null || value === undefined) return t("pi.audit.logEmpty");
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX)}…` : text;
  }, [t]);

  return (
    <div className="flex w-full flex-col gap-5 px-4 py-8 md:px-8">
      <PageHeader
        title={t("pi.audit.title")}
        description={t("pi.audit.description")}
        action={
          dirty ? (
            <Button type="button" variant="ghost" size="sm" onClick={reset}>
              {t("pi.audit.clearFilters")}
            </Button>
          ) : null
        }
      />

      <section className="flex flex-wrap items-center gap-2">
        <select
          value={filters.flag}
          onChange={(event) => patch("flag", event.target.value)}
          className={FIELD_CLASS}
          aria-label={t("pi.audit.filterFlag")}
        >
          <option value="">{t("pi.audit.allFlags")}</option>
          {PI_ACTION_FLAGS.map((value) => (
            <option key={value} value={value}>{t(FLAG_LABELS[value])}</option>
          ))}
        </select>
        <select
          value={filters.source}
          onChange={(event) => patch("source", event.target.value)}
          className={FIELD_CLASS}
          aria-label={t("pi.audit.filterSource")}
        >
          <option value="">{t("pi.audit.allSources")}</option>
          {PI_ACTION_SOURCES.map((value) => (
            <option key={value} value={value}>{t(SOURCE_LABELS[value])}</option>
          ))}
        </select>
        <select
          value={filters.tool}
          onChange={(event) => patch("tool", event.target.value)}
          className={FIELD_CLASS}
          aria-label={t("pi.audit.filterTool")}
        >
          <option value="">{t("pi.audit.allTools")}</option>
          {toolOptions.map((value) => (
            <option key={value} value={value}>{actionLabel(value)}</option>
          ))}
        </select>
        <select
          value={filters.targetTable}
          onChange={(event) => patch("targetTable", event.target.value)}
          className={FIELD_CLASS}
          aria-label={t("pi.audit.filterTarget")}
        >
          <option value="">{t("pi.audit.allTargets")}</option>
          {PI_AUDIT_TARGET_TABLES.map((value) => (
            <option key={value} value={value}>{targetLabel(value)}</option>
          ))}
        </select>
        <Input
          value={ownerDraft}
          onChange={(event) => setOwnerDraft(event.target.value)}
          className="h-9 w-auto min-w-[10rem]"
          placeholder={t("pi.audit.filterOwner")}
          aria-label={t("pi.audit.filterOwner")}
        />
        <Input
          type="date"
          value={filters.from}
          onChange={(event) => patch("from", event.target.value)}
          className="h-9 w-auto"
          aria-label={t("pi.audit.filterFrom")}
        />
        <Input
          type="date"
          value={filters.to}
          onChange={(event) => patch("to", event.target.value)}
          className="h-9 w-auto"
          aria-label={t("pi.audit.filterTo")}
        />
        <Input
          value={keywordDraft}
          onChange={(event) => setKeywordDraft(event.target.value)}
          className="h-9 min-w-[16rem] flex-1"
          placeholder={t("pi.audit.keywordPlaceholder")}
          aria-label={t("pi.audit.filterKeyword")}
        />
      </section>
      {keywordDraft ? (
        <p className="-mt-3 text-[11px] text-muted-foreground">{t("pi.audit.filterHint")}</p>
      ) : null}

      {entries.length === 0 ? (
        <EmptyState icon={<ScrollText />} title={t("pi.audit.empty")} />
      ) : (
        <section className="divide-y divide-border overflow-hidden rounded-[14px] border bg-card shadow-xs">
          {entries.map((entry) => {
            const changes = changedFields(entry);
            const headline = headlineText(entry);
            const expanded = expandedId === entry.id;
            return (
              <article key={entry.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                  <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                    {formatPiTime(entry.writtenAt)}
                  </span>
                  <span className="font-medium">
                    {actionLabel(entry.tool)}
                    {!hasActionWord(entry.tool) ? (
                      <span className="ml-1 font-mono text-[11px] font-normal text-muted-foreground">
                        {entry.tool}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-muted-foreground">{targetLabel(entry.targetTable)}</span>
                  {headline ? (
                    <span className="max-w-[30rem] truncate text-muted-foreground" title={headline}>
                      {headline}
                    </span>
                  ) : null}
                  <span className="ml-auto flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <Badge tone={FLAG_TONE[entry.flag]}>{t(FLAG_LABELS[entry.flag])}</Badge>
                    <span>{t(SOURCE_LABELS[entry.source])}</span>
                    <span aria-hidden>·</span>
                    <span title={entry.ownerUserId}>
                      {t("pi.audit.logOperator")}：{entry.ownerLabel}
                    </span>
                  </span>
                </div>

                {entry.flag === "delete" ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">{t("pi.audit.logDeleted")}</p>
                ) : entry.beforeJson === null ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">{t("pi.audit.logAdded")}</p>
                ) : changes.length === 0 ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">{t("pi.audit.logNoChange")}</p>
                ) : (
                  <ul className="mt-1.5 flex flex-col gap-1 text-xs">
                    {changes.map((change) => (
                      <li key={change.field} className="flex flex-wrap items-center gap-x-1.5">
                        <span className="w-24 shrink-0 text-muted-foreground">
                          {fieldLabel(change.field)}
                        </span>
                        <span className="text-muted-foreground line-through">
                          {valueText(change.from)}
                        </span>
                        <span aria-hidden>→</span>
                        <span className="font-medium">{valueText(change.to)}</span>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setExpandedId((prev) => (prev === entry.id ? "" : entry.id))}
                  >
                    {expanded ? t("pi.audit.logHideRaw") : t("pi.audit.logShowRaw")}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => void copyRecord(entry)}>
                    {copiedId === entry.id ? t("pi.audit.copied") : t("pi.audit.copyJson")}
                  </Button>
                  {entry.rolledBackAt ? (
                    <span className="text-xs text-muted-foreground">
                      {t("pi.audit.rolledBack")} · {formatPiTime(entry.rolledBackAt)}
                    </span>
                  ) : null}
                </div>

                {expanded ? (
                  <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2">
                    <div className="rounded-lg bg-muted/50 p-2">
                      <p className="mb-1 text-[10px] uppercase text-muted-foreground">
                        {t("pi.audit.before")}
                      </p>
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all text-xs">
                        {prettyJson(entry.beforeJson)}
                      </pre>
                    </div>
                    <div className="rounded-lg bg-muted/50 p-2">
                      <p className="mb-1 text-[10px] uppercase text-muted-foreground">
                        {t("pi.audit.after")}
                      </p>
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all text-xs">
                        {prettyJson(entry.afterJson)}
                      </pre>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </section>
      )}

      {hasMore ? (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={loading}
            onClick={() => void fetchPage(entries[entries.length - 1])}
          >
            {t("pi.audit.more")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
