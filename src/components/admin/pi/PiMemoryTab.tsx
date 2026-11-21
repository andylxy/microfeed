/**
 * Pi 助手 · 记忆 tab（ADR-0077 T03）：三段事实（current / uncertain / historical）+
 * 冲突评审常驻区 + 行内 5 操作 + FTS 防抖搜索。
 *
 * 纠错走 `ajax/pi/facts/[id]/correct`（新行 active + 旧行 historical 同 batch）；
 * 删除是物理删除（ADR-0080），连同指向该事实的评审行一起删。
 *
 * 交互形制逐条照 talorys `apps/web/src/pages/MemoryPage.tsx`（宽度为例外，见下）：
 * - 根容器原照 §89 居中窄栏 `mx-auto max-w-3xl`，**已按用户要求改为 `w-full` 铺满
 *   详情页**（填满 AdminShell `max-w-[90rem]`，仅留 padding）；纵向节奏仍按各区块自己的
 *   margin（§126 页头 pb-6 / §104 分段 mb-4 / §125 搜索 mb-6 / §242 评审 mb-8 / §157 分组 space-y-8），
 *   父级不加 gap；
 * - §90-103 页头 description = 副标题 + 「已加载 N 条」，标题 `text-2xl`；
 * - §51-54 搜索 250ms 防抖、无提交按钮；
 * - §130 评审卡常驻列表上方，§248-272 卡内 reason 在上、`<dl>` 双方正文、四动作按
 *   keepBoth(outline) / 主操作 / replace(outline) / discard(ghost) 排布；
 * - §160-163 分组：小号大写字标题 + 计数 + 分类色点，卡片只有描边与分隔线（无阴影）；
 * - §166-184 行两行结构：正文 15px + 内联状态徽章（uncertain / historical 常挂，
 *   active 只在「全部」段挂 —— 单状态段整列同值，挂了只是刷屏），
 *   下一行单行元信息 source · 相对时间 · 生效期 · 替换链；分类由分组标题承担，不再逐行重复；
 * - §187-209 行内 5 操作，hover 才显形（`md:focus-within` 兼顾键盘）；
 * - §140-154 空态 3 标题 + 按 tab 变化的描述；§343-406 弹窗底部 border-t 操作条，
 *   取消 ghost 在前、主操作在后，整组靠右。
 *
 * 数据完整性处理（逐条核过后端实现）：
 * - facts 三路 fetch 带 status + limit=200：后端无 status 时回落 active、clampLimit 默认 50，
 *   单路拉会截断且漏掉 uncertain / historical 段。
 * - reviews 请求带 limit=200：默认上限 50，待评审第 51 条起否则永不显示。
 * - 搜索用 AbortController + 关键词比对，丢掉过期响应；清空输入立即退出搜索态。
 * - 标记历史 / 恢复只 PUT `status` 一个字段：updateFact 是合并语义，带全字段会覆盖
 *   别处并发改过的 category / source。
 * - 写操作成功后退出搜索态：allFacts 取的是 hits，只刷 facts 会让列表停在旧结果。
 * - 404 / 409 统一走 `settleStaleWrite`：提示专用文案、收掉发起操作的面板、退出搜索态、
 *   重拉列表；DELETE 的 404 例外，那是幂等收尾不弹错。
 * - 纠错按钮仅 active 行渲染：后端对非 active 直接 409。
 * - supersededBy 目标不在已加载范围内时不渲染跳转入口：点了没有任何反馈。
 * - 分组 key 用含 NUL 的哨兵，用户输入不可能撞上。
 *
 * 事实创建入口（本轮补齐，此前 uncertain / pi_fact_review 只能直写库）：
 * - 新建与编辑共用同一个弹窗（talorys §365-428 MemoryEditor），字段 = 内容 / 分类 / 来源 / 状态，
 *   新建时多一个生效期（编辑接口不收该字段）；建的时候就能选「待确认」，不用建完再点编辑。
 * - 状态三值走 `AdminSelect`（项目共用下拉，与 PiTaskTab 同一组件），新建时透传 `status`，
 *   编辑时只在状态真的变了才并入 PUT body。
 * - 行内「提交评审」按钮走 `submitPiFactReviewHandler` 的建评审分支（不带 reviewId），
 *   对方候选取全量 facts，正反两向查重避免同一对事实出两张卡。
 * - 三个能力后端本就具备（`piFactCreateSchema` / `piFactUpdateSchema.status` /
 *   `piFactReviewCreateSchema`），本轮零服务端改动、零新端点。
 */

import {useCallback, useEffect, useMemo, useRef, useState} from "react";

import {
  Archive,
  ArchiveRestore,
  Brain,
  Clock,
  GitCompare,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import AdminDialog from "@/components/admin/shared/AdminDialog";
import AdminSelect, {type AdminSelectOption} from "@/components/admin/shared/AdminSelect";
import {Badge, type BadgeTone} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {EmptyState} from "@/components/ui/empty-state";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {PageHeader} from "@/components/ui/page-header";
import {Skeleton} from "@/components/ui/skeleton";
import {StatusTabs} from "@/components/ui/status-tabs";
import {Textarea} from "@/components/ui/textarea";
import {cn} from "@/lib/utils";
import {ADMIN_URLS} from "@/shared/StringUtils";
import {
  PI_FACT_CONTENT_MAX,
  PI_FACT_RELATIONSHIPS,
  PI_FACT_STATUSES,
  type PiFact,
  type PiFactRelationship,
  type PiFactReview,
  type PiFactReviewAction,
  type PiFactStatus,
} from "@/shared/Pi";

import {PiDeleteDialog} from "./PiDeleteDialog";
import {formatPiRelative, piRelativeLabels} from "./piFormat";
import {UNGROUPED_KEY, groupByKey} from "./piGrouping";
import {useStaleWriteSettler} from "./piStaleWrite";

interface FactsResponse {
  entries: PiFact[];
}

interface ReviewsResponse {
  entries: PiFactReview[];
}

interface SearchResponse {
  current: PiFact[];
  uncertain: PiFact[];
  historical: PiFact[];
}

/**
 * 分类色相：分类是用户自填的自由文本，没有固定枚举，用 6 个色相按名字稳定取色 ——
 * 同一个分类在分组标题与弹窗候选里始终同色，刷新、切语言都不变。
 * 色相刻意避开状态徽章用的琥珀（待确认）与中性灰（历史），分类与状态一眼可分。
 */
const CATEGORY_TONES = {
  blue: {
    text: "text-blue-700 dark:text-blue-300",
    dot: "bg-blue-500",
    badge: "border-blue-500/40 bg-blue-500/20 text-blue-700 dark:text-blue-300",
  },
  violet: {
    text: "text-violet-700 dark:text-violet-300",
    dot: "bg-violet-500",
    badge: "border-violet-500/40 bg-violet-500/20 text-violet-700 dark:text-violet-300",
  },
  teal: {
    text: "text-teal-700 dark:text-teal-300",
    dot: "bg-teal-500",
    badge: "border-teal-500/40 bg-teal-500/20 text-teal-700 dark:text-teal-300",
  },
  rose: {
    text: "text-rose-700 dark:text-rose-300",
    dot: "bg-rose-500",
    badge: "border-rose-500/40 bg-rose-500/20 text-rose-700 dark:text-rose-300",
  },
  sky: {
    text: "text-sky-700 dark:text-sky-300",
    dot: "bg-sky-500",
    badge: "border-sky-500/40 bg-sky-500/20 text-sky-700 dark:text-sky-300",
  },
  fuchsia: {
    text: "text-fuchsia-700 dark:text-fuchsia-300",
    dot: "bg-fuchsia-500",
    badge: "border-fuchsia-500/40 bg-fuchsia-500/20 text-fuchsia-700 dark:text-fuchsia-300",
  },
} as const;

const CATEGORY_TONE_KEYS = Object.keys(CATEGORY_TONES) as (keyof typeof CATEGORY_TONES)[];

/** 分类名 → 色相：字符码累加取模，逐字符确定，不依赖 locale 或插入顺序。 */
const categoryTone = (value: string) => {
  let sum = 0;
  for (const ch of value) sum = (sum * 31 + (ch.codePointAt(0) ?? 0)) % 9973;
  // 取模结果必在键数组范围内；noUncheckedIndexedAccess 让数组下标结果带 undefined。
  const key = CATEGORY_TONE_KEYS[sum % CATEGORY_TONE_KEYS.length]!;
  return CATEGORY_TONES[key];
};

type FactFilter = "all" | "current" | "uncertain" | "historical" | "review";

/** 新建与编辑共用同一份草稿；`original` 只在编辑态存在，用来只提交真正改过的字段。 */
interface FactDraft {
  content: string;
  category: string;
  source: string;
  status: PiFactStatus;
}

type FactEditor =
  // 生效期只有新建时能填：`piFactUpdateSchema` 没有 validFrom，编辑走 PUT 发不上去。
  | ({mode: "new"; validFrom: string} & FactDraft)
  | ({mode: "edit"; id: string; original: FactDraft} & FactDraft);

const SOURCE_KEYS = {
  manual: "pi.memory.sourceManual",
  agent: "pi.memory.sourceAgent",
  import: "pi.memory.sourceImport",
  remote: "pi.memory.sourceRemote",
  // correctFact 固定写 source='correction'，不映射就会在中文界面露出英文原值。
  correction: "pi.memory.sourceCorrection",
} as const;

/**
 * 来源五种值同用一个 indigo 色系，按明度档位（500→900）区分，彼此不同色。
 * 分类已占 blue/violet/teal/rose/sky/fuchsia 六个色相，来源另起色系避免撞色；
 * 底色 20% + 边框 40% 与分类徽章同规格，浅色主题下也看得见。
 */
const SOURCE_TONES: Record<keyof typeof SOURCE_KEYS, {text: string; badge: string}> = {
  manual: {
    text: "text-indigo-500 dark:text-indigo-300",
    badge: "border-indigo-500/40 bg-indigo-500/20 text-indigo-600 dark:text-indigo-300",
  },
  agent: {
    text: "text-indigo-600 dark:text-indigo-300",
    badge: "border-indigo-600/40 bg-indigo-600/20 text-indigo-700 dark:text-indigo-300",
  },
  import: {
    text: "text-indigo-700 dark:text-indigo-200",
    badge: "border-indigo-700/40 bg-indigo-700/20 text-indigo-800 dark:text-indigo-200",
  },
  remote: {
    text: "text-indigo-800 dark:text-indigo-200",
    badge: "border-indigo-800/40 bg-indigo-800/20 text-indigo-900 dark:text-indigo-200",
  },
  correction: {
    text: "text-indigo-900 dark:text-indigo-100",
    badge: "border-indigo-900/40 bg-indigo-900/20 text-indigo-950 dark:text-indigo-100",
  },
};

const FACT_STATUS_KEYS = {
  active: "pi.memory.statusActive",
  historical: "pi.memory.historical",
  uncertain: "pi.memory.uncertain",
} as const;

/**
 * 状态徽章配色：三值各一色（有效=绿 / 待确认=琥珀 / 历史=灰）。
 * 分类占其余 6 个色相，两类标签一眼可分。
 */
const STATUS_TONES: Record<PiFactStatus, BadgeTone> = {
  active: "success",
  uncertain: "warning",
  historical: "neutral",
};

const RELATIONSHIP_KEYS = {
  contradiction: "pi.memory.relationshipContradiction",
  possible_update: "pi.memory.relationshipPossibleUpdate",
  supersedes: "pi.memory.relationshipSupersedes",
  refines: "pi.memory.relationshipRefines",
} as const;

/** 下拉 label 取正文前 40 字：单条正文上限 2000 字，整段铺进列表撑不开。 */
const truncateLabel = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}…` : text;

export function PiMemoryTab() {
  const {t} = useTranslation();
  const [facts, setFacts] = useState<PiFact[]>([]);
  const [reviews, setReviews] = useState<PiFactReview[]>([]);
  // `original` 保留纠错前的内容：说明文案要显示旧事实，`text` 会随输入改变。
  const [correcting, setCorrecting] = useState<{id: string; text: string; original: string} | null>(null);
  // 新建与编辑共用同一个弹窗（talorys §365-428 MemoryEditor 的形制）：建的时候就能选分类 /
  // 来源 / 状态，不用建完再点编辑补。
  const [editor, setEditor] = useState<FactEditor | null>(null);
  const [savingEditor, setSavingEditor] = useState(false);
  // 提交冲突评审：状态里带对方 id / 关系 / 原因，打开时只带 factId。
  const [reviewing, setReviewing] = useState<
    {factId: string; otherId: string; relationship: PiFactRelationship; reason: string} | null
  >(null);
  const [submittingReview, setSubmittingReview] = useState(false);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [hits, setHits] = useState<SearchResponse | null>(null);
  const [filter, setFilter] = useState<FactFilter>("all");
  // 加载/失败两态（参照 PiTaskTab）：首帧出骨架，端点失败出重试空态而非空白。
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  // 并发守卫：写操作进行中时锁定该行的按钮与确认框，防双击重复请求。
  const [busyId, setBusyId] = useState<string | null>(null);
  // 评审处理单独的守卫：一条评审的四个动作按钮共用，避免重复提交撞 409。
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  // 行尾删除按钮的确认框。
  const [rowDeleteFact, setRowDeleteFact] = useState<PiFact | null>(null);
  // 历史链跳转后的高亮行。
  const [focusedId, setFocusedId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const latestTerm = useRef("");

  const labels = useMemo(() => piRelativeLabels(t), [t]);

  /**
   * 四路并发拉数据：facts 显式 status + limit=200，reviews 带 limit=200。
   * 后端 listPiFactsHandler 无 status 时回落 active、clampLimit 默认 50，漏掉参数就会
   * 截断并让其他两段恒空；评审列表同理。任一 !ok 一律 throw。
   */
  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const [activeRes, uncertainRes, historicalRes, reviewsRes] = await Promise.all([
        fetch(`${ADMIN_URLS.ajaxPiFacts()}?status=active&limit=200`, {cache: "no-store"}),
        fetch(`${ADMIN_URLS.ajaxPiFacts()}?status=uncertain&limit=200`, {cache: "no-store"}),
        fetch(`${ADMIN_URLS.ajaxPiFacts()}?status=historical&limit=200`, {cache: "no-store"}),
        fetch(`${ADMIN_URLS.ajaxPiFactReviews()}?limit=200`, {cache: "no-store"}),
      ]);
      if (!activeRes.ok) throw new Error(`HTTP ${activeRes.status}`);
      if (!uncertainRes.ok) throw new Error(`HTTP ${uncertainRes.status}`);
      if (!historicalRes.ok) throw new Error(`HTTP ${historicalRes.status}`);
      if (!reviewsRes.ok) throw new Error(`HTTP ${reviewsRes.status}`);
      const [active, uncertain, historical, reviewList] = await Promise.all([
        activeRes.json() as Promise<FactsResponse>,
        uncertainRes.json() as Promise<FactsResponse>,
        historicalRes.json() as Promise<FactsResponse>,
        reviewsRes.json() as Promise<ReviewsResponse>,
      ]);
      setFacts([...(active.entries ?? []), ...(uncertain.entries ?? []), ...(historical.entries ?? [])]);
      setReviews(reviewList.entries ?? []);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 退出搜索态：写操作后列表要反映最新状态，搜索结果是旧快照。 */
  const exitSearch = useCallback(() => {
    if (hits === null && query === "") return;
    abortRef.current?.abort();
    abortRef.current = null;
    latestTerm.current = "";
    setQuery("");
    setDebounced("");
    setHits(null);
  }, [hits, query]);

  /** 404 / 409 收尾：五个写操作共用，各传自己的文案与要收的面板。 */
  const settleStaleWrite = useStaleWriteSettler(load, exitSearch);

  /**
   * 输入 250ms 后落到 debounced。
   * 清空输入时立刻中止在途请求并退出搜索态，不等定时器：否则界面在 250ms 内继续显示旧结果，
   * 且在途响应还可能把它写回来。strip 双引号在取值处完成，toFtsPhrase 用双引号包裹短语
   * 且内部零转义，输入含 `"` 会打破引号触发 FTS5 syntax error。
   */
  useEffect(() => {
    const term = query.trim().replaceAll('"', "");
    if (term === "") {
      abortRef.current?.abort();
      abortRef.current = null;
      latestTerm.current = "";
      setDebounced("");
      setHits(null);
      return;
    }
    const timer = window.setTimeout(() => setDebounced(term), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  /** debounced 变化即发搜索请求；旧请求 abort，响应回来再比对关键词，不一致丢弃。 */
  useEffect(() => {
    if (debounced === "") return;
    const controller = new AbortController();
    abortRef.current = controller;
    latestTerm.current = debounced;
    void (async () => {
      try {
        const res = await fetch(`${ADMIN_URLS.ajaxPiFactSearch(debounced)}&limit=200`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as SearchResponse;
        if (latestTerm.current !== debounced) return;
        setHits(data);
      } catch {
        // 主动取消不是错误，丢弃即可；真实失败才提示。
        if (controller.signal.aborted) return;
        showToast(t("common.networkError"), "error");
      }
    })();
    return () => controller.abort();
  }, [debounced, t]);

  useEffect(() => () => abortRef.current?.abort(), []);

  /** 打开空草稿：分类 / 来源 / 状态 / 生效期与编辑态同形状，建的时候就能填全。 */
  const openNewFact = useCallback(() => {
    setEditor({mode: "new", content: "", category: "", source: "", status: "active", validFrom: ""});
  }, []);

  /** 打开编辑：把原值一起存进 `original`，保存时用来判断哪些字段真的改过。 */
  const openEditorFor = useCallback((fact: PiFact) => {
    const original: FactDraft = {
      content: fact.content,
      category: fact.category ?? "",
      source: fact.source ?? "",
      status: fact.status,
    };
    setEditor({mode: "edit", id: fact.id, ...original, original});
  }, []);

  const submitCorrection = useCallback(async () => {
    if (!correcting || busyId !== null) return;
    const content = correcting.text.trim();
    if (!content) return;
    setBusyId(correcting.id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiFactCorrect(correcting.id), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({factId: correcting.id, content}),
      });
      // 后端只允许纠错 active 事实，其它状态返回 409，用专用文案。
      if (settleStaleWrite(res.status, t("pi.memory.correctConflict"), () => setCorrecting(null))) {
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setCorrecting(null);
      exitSearch();
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId(null);
    }
  }, [busyId, correcting, exitSearch, load, settleStaleWrite, t]);

  /**
   * 保存草稿：新建走 POST（带 category / source / status），编辑走 PUT 且只带真正改过的字段。
   * updateFact 是合并语义，编辑时把全字段发回去会覆盖别处并发改过的值；一个字段都没改时
   * 不发空 body（后端对空对象返回 400），直接收窗。
   */
  const saveEditor = useCallback(async () => {
    if (!editor || savingEditor) return;
    const content = editor.content.trim();
    if (!content || content.length > PI_FACT_CONTENT_MAX) return;
    setSavingEditor(true);
    try {
      if (editor.mode === "new") {
        const payload: Record<string, string> = {content, status: editor.status};
        const category = editor.category.trim();
        const source = editor.source.trim();
        if (category !== "") payload.category = category;
        if (source !== "") payload.source = source;
        // 留空则不传：store 缺省取写入时刻，与旧行为一致。
        if (editor.validFrom !== "") payload.validFrom = editor.validFrom;
        const res = await fetch(ADMIN_URLS.ajaxPiFacts(), {
          method: "POST",
          headers: {"content-type": "application/json"},
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } else {
        const payload: Record<string, string> = {};
        if (content !== editor.original.content) payload.content = content;
        if (editor.category.trim() !== editor.original.category.trim()) {
          payload.category = editor.category.trim();
        }
        if (editor.source.trim() !== editor.original.source.trim()) {
          payload.source = editor.source.trim();
        }
        if (editor.status !== editor.original.status) payload.status = editor.status;
        if (Object.keys(payload).length === 0) {
          setEditor(null);
          return;
        }
        const res = await fetch(ADMIN_URLS.ajaxPiFact(editor.id), {
          method: "PUT",
          headers: {"content-type": "application/json"},
          body: JSON.stringify(payload),
        });
        // 记忆已被别处删除：404 明确提示而非误报网络错误。
        if (settleStaleWrite(res.status, t("errors.pi.notFound"), () => setEditor(null))) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      }
      setEditor(null);
      // 新建与编辑给同一句反馈：否则点「添加」后界面只是静默刷新，看不出成功。
      showToast(t("pi.memory.saved"), "success");
      exitSearch();
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setSavingEditor(false);
    }
  }, [editor, exitSearch, load, savingEditor, settleStaleWrite, t]);

  /**
   * 提交冲突评审：同一对事实已有未处理评审时不重复建（后端无唯一约束，重复会出两张卡）。
   * 正反两向都查：从 B 行发起指向 A，与已有的 A→B 是同一条冲突。
   */
  const submitReview = useCallback(async () => {
    if (!reviewing || submittingReview) return;
    if (reviewing.otherId === "") {
      showToast(t("pi.memory.reviewPickOther"), "error");
      return;
    }
    const duplicated = reviews.some((review) =>
      (review.factId === reviewing.factId && review.otherId === reviewing.otherId) ||
      (review.factId === reviewing.otherId && review.otherId === reviewing.factId),
    );
    if (duplicated) {
      showToast(t("pi.memory.reviewExists"), "error");
      return;
    }
    setSubmittingReview(true);
    try {
      const payload: Record<string, string> = {
        factId: reviewing.factId,
        otherId: reviewing.otherId,
        relationship: reviewing.relationship,
      };
      const reason = reviewing.reason.trim();
      if (reason !== "") payload.reason = reason;
      const res = await fetch(ADMIN_URLS.ajaxPiFactReviews(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify(payload),
      });
      // 任一侧已被删除：建评审会 404。
      if (settleStaleWrite(res.status, t("errors.pi.notFound"), () => setReviewing(null))) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setReviewing(null);
      showToast(t("pi.memory.reviewSubmitted"), "success");
      // 评审卡只挂在「全部」与「需评审」两段：停在「当前有效」提交后看不到新卡，
      // 会以为没生效，所以从其余段提交时切回「全部」。
      setFilter((cur) => (cur === "review" || cur === "all" ? cur : "all"));
      exitSearch();
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setSubmittingReview(false);
    }
  }, [exitSearch, load, reviews, reviewing, settleStaleWrite, submittingReview, t]);

  /**
   * 切换状态（标记历史 / 恢复）：PUT 只发 `status` 一个字段。
   * updateFact 未传字段取库内原值，带全字段会把别处并发改过的 category / source
   * 用页面旧值覆盖。这两个动作不写 superseded_by / valid_until，产生的历史行这两项恒为空，
   * 元信息行按缺项不渲染。
   */
  const changeStatus = useCallback(async (id: string, status: PiFactStatus) => {
    if (busyId !== null) return;
    setBusyId(id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiFact(id), {
        method: "PUT",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({status}),
      });
      // 行已被别处删除：没有面板要收，该行按钮的锁由 finally 放开。
      if (settleStaleWrite(res.status, t("errors.pi.notFound"))) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      exitSearch();
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId(null);
    }
  }, [busyId, exitSearch, load, settleStaleWrite, t]);

  /**
   * 删除记忆：DELETE 404 视为已删（幂等收尾，不弹错）；成功后若处于搜索态，
   * 同步从三段 hits 过滤掉被删行，避免幽灵 id 滞留。
   * 404 在这里是「目标已不在」的正常收尾，不走 `settleStaleWrite`：那里会弹错文案。
   */
  const removeFact = useCallback(async (id: string) => {
    if (busyId !== null) return;
    setBusyId(id);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiFact(id), {method: "DELETE"});
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      setRowDeleteFact(null);
      setHits((current) =>
        current === null
          ? null
          : {
              current: current.current.filter((f) => f.id !== id),
              uncertain: current.uncertain.filter((f) => f.id !== id),
              historical: current.historical.filter((f) => f.id !== id),
            },
      );
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setBusyId(null);
    }
  }, [busyId, load, t]);

  /**
   * 处理评审：四个动作都会改事实（replace / merge 把一侧转历史，discard 物理删一侧），
   * 搜索态下 hits 是旧快照，办完必须退出搜索态回列表看结果。
   */
  const resolveReview = useCallback(async (reviewId: string, action: PiFactReviewAction) => {
    if (resolvingId !== null) return;
    setResolvingId(reviewId);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiFactReviews(), {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({reviewId, action}),
      });
      // 同一条评审被别处处理过：提示可读文案并刷新，不报网络错误。
      if (settleStaleWrite(res.status, t("errors.pi.reviewResolved"))) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      exitSearch();
      void load();
    } catch {
      showToast(t("common.networkError"), "error");
    } finally {
      setResolvingId(null);
    }
  }, [exitSearch, load, resolvingId, settleStaleWrite, t]);

  // 搜索态用三段合并；普通态用 facts（三路 fetch 已合并三段）。
  // 放在 focusFact 的效果之前：那个效果要拿 allFacts 当依赖，晚声明会撞 TDZ。
  const allFacts = useMemo(
    () => (hits ? [...hits.current, ...hits.uncertain, ...hits.historical] : facts),
    [hits, facts],
  );

  /**
   * 跳转到被取代的新事实：切到 all 段确保该行在屏上，再定位高亮。
   * 目标不在已加载范围内时调用方不渲染入口。
   */
  const focusFact = useCallback((id: string) => {
    setFilter("all");
    setFocusedId(id);
  }, []);

  /**
   * 目标行渲染出来后再滚动：从「需评审」等空列表段切到 all 时，setTimeout(0) 可能
   * 早于 React 提交，元素还没进 DOM，滚动就落空了。focusedId / filter / allFacts
   * 任一变化都重新找一次，找到才滚动并起清除计时。
   * 高亮 4s 后去掉：常亮会像选中态，时间太短又看不出「刚跳到这儿」。
   */
  useEffect(() => {
    if (focusedId === null) return;
    const row = document.getElementById(`pi-fact-${focusedId}`);
    if (!row) return;
    row.scrollIntoView({block: "center", behavior: "smooth"});
    const timer = window.setTimeout(() => setFocusedId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [focusedId, filter, allFacts]);

  /**
   * source 是自由文本列：四种已知来源走本地化文案，其余自定义值原样显示。
   * talorys §42-43 把未知值也归到「手动」，microfeed 的 source 允许用户随手填写，
   * 归并会丢掉用户写的来源名。
   */
  const sourceLabel = (value: string) => {
    const name = (value === "" ? "manual" : value) as keyof typeof SOURCE_KEYS;
    const tone = SOURCE_TONES[name];
    if (!tone) return value;
    return <span className={tone.text}>{t(SOURCE_KEYS[name])}</span>;
  };

  /**
   * 单行行项（照 talorys §165-211）：正文 + 内联状态徽章，下一行元信息，
   * 右侧 hover 显形的 5 个操作。
   */
  const renderFact = (fact: PiFact) => {
    const superseded = fact.supersededBy ? allFacts.find((f) => f.id === fact.supersededBy) : undefined;
    // 生效期：markPast / restore 不写 validUntil，缺项就不渲染，不留占位符。
    const validFrom = fact.validFrom ? fact.validFrom.slice(0, 10) : null;
    const validUntil = fact.validUntil ? fact.validUntil.slice(0, 10) : null;
    return (
      <li
        key={fact.id}
        id={`pi-fact-${fact.id}`}
        className={cn(
          "group flex items-start gap-3 px-4 py-3",
          focusedId === fact.id && "ring-2 ring-ring",
        )}
      >
        <div className="min-w-0 flex-1">
          <p
            className={cn(
              // §167 正文 15px（比项目列表行的 14px 大一号，与源码一致）。
              "text-[15px] leading-6",
              fact.status === "historical" && "text-muted-foreground",
            )}
          >
            {fact.content}
            {/* 状态三值各一色。「全部」段要能区分状态所以 active 也挂；
                单状态段（当前有效 / 待确认 / 历史）里整列同值，挂了只是刷屏。 */}
            {fact.status === "active" && filter !== "all" ? null : (
              <Badge tone={STATUS_TONES[fact.status]} className="ml-2 align-middle">
                {t(FACT_STATUS_KEYS[fact.status])}
              </Badge>
            )}
          </p>
          {/* §172-184 单行元信息；分类由分组标题承担，行内不再重复一遍。 */}
          <p className="mt-0.5 text-xs text-muted-foreground">
            {/* updatedAt 是「最后变动时间」：状态切换也会刷新它，所以刚标记为历史的行显示「刚刚」。 */}
            {sourceLabel(fact.source)} · {formatPiRelative(fact.updatedAt, labels)}
            {validFrom ? ` · ${t("pi.memory.since", {date: validFrom})}` : null}
            {validUntil ? ` · ${t("pi.memory.until", {date: validUntil})}` : null}
            {superseded ? (
              <>
                {" · "}
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => focusFact(superseded.id)}
                >
                  {t("pi.memory.newer")}
                </button>
              </>
            ) : null}
          </p>
        </div>
        <div className="flex shrink-0 gap-0.5 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100">
          {superseded ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="shrink-0 hover:text-foreground"
              aria-label={t("pi.memory.newer")}
              title={t("pi.memory.newer")}
              onClick={() => focusFact(superseded.id)}
            >
              <Clock className="size-4" />
            </Button>
          ) : null}
          {/* 后端只允许纠错 active 事实，其它状态点了必然 409。 */}
          {fact.status === "active" ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="shrink-0 hover:text-foreground"
              aria-label={t("pi.memory.correct")}
              title={t("pi.memory.correct")}
              onClick={() => setCorrecting({id: fact.id, text: fact.content, original: fact.content})}
            >
              <RefreshCw className="size-4" />
            </Button>
          ) : null}
          {fact.status === "historical" ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="shrink-0 hover:text-foreground"
              aria-label={t("pi.memory.restore")}
              title={t("pi.memory.restoreHint")}
              disabled={busyId === fact.id}
              onClick={() => void changeStatus(fact.id, "active")}
            >
              <ArchiveRestore className="size-4" />
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="shrink-0 hover:text-foreground"
              aria-label={t("pi.memory.markPast")}
              title={t("pi.memory.markPastHint")}
              disabled={busyId === fact.id}
              onClick={() => void changeStatus(fact.id, "historical")}
            >
              <Archive className="size-4" />
            </Button>
          )}
          {/* 评审入口：talorys 由服务端自动判定冲突，microfeed 无检测，改由用户在这里
              指定「和哪条冲突」。排在编辑之前：不含替换链跳转时 active 行 5 个，与
              talorys §186-209 持平；带替换链的行再多一个 Clock 跳转，共 6 个。 */}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 hover:text-foreground"
            aria-label={t("pi.memory.submitReview")}
            title={t("pi.memory.submitReview")}
            onClick={() => setReviewing({factId: fact.id, otherId: "", relationship: "possible_update", reason: ""})}
          >
            <GitCompare className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 hover:text-foreground"
            aria-label={t("pi.memory.edit")}
            title={t("pi.memory.edit")}
            onClick={() => openEditorFor(fact)}
          >
            <Pencil className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 text-muted-foreground hover:text-destructive"
            aria-label={t("pi.memory.remove")}
            title={t("pi.memory.remove")}
            onClick={() => setRowDeleteFact(fact)}
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      </li>
    );
  };

  const filtered = useMemo(() => {
    // review 段的全部信息在评审卡里，主列表置空避免同一条事实出现两次。
    if (filter === "review") return [];
    if (filter === "all") return allFacts;
    if (filter === "current") return allFacts.filter((f) => f.status === "active");
    if (filter === "uncertain") return allFacts.filter((f) => f.status === "uncertain");
    return allFacts.filter((f) => f.status === "historical");
  }, [allFacts, filter]);
  // 按 category 分组（talorys Memory 的分组列表形态）；空 category 归哨兵组。
  const groups = useMemo(() => groupByKey(filtered, (fact) => fact.category), [filtered]);

  const counts = useMemo(() => {
    let active = 0;
    let uncertain = 0;
    let historical = 0;
    // 取全量 facts 而非搜索命中：talorys §106 的 counts 来自服务端全局计数，
    // 搜索时 tab 上的数字不跟着变。
    for (const fact of facts) {
      if (fact.status === "active") active += 1;
      else if (fact.status === "uncertain") uncertain += 1;
      else historical += 1;
    }
    return {active, uncertain, historical};
  }, [facts]);

  /** 已有分类：从全量 facts 收集（搜索态下 hits 只是子集），最多 8 个供快捷填入。 */
  const categoryOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const fact of facts) {
      const value = fact.category.trim();
      if (value) seen.add(value);
    }
    return [...seen].slice(0, 8);
  }, [facts]);

  const statusOptions: AdminSelectOption[] = useMemo(
    () => PI_FACT_STATUSES.map((value) => ({value, label: t(FACT_STATUS_KEYS[value])})),
    [t],
  );
  const relationshipOptions: AdminSelectOption[] = useMemo(
    () => PI_FACT_RELATIONSHIPS.map((value) => ({value, label: t(RELATIONSHIP_KEYS[value])})),
    [t],
  );
  const statusValue = editor
    ? statusOptions.find((option) => option.value === editor.status) ?? null
    : null;
  const relationshipValue = reviewing
    ? relationshipOptions.find((option) => option.value === reviewing.relationship) ?? null
    : null;
  /**
   * 评审对方候选：取全量 facts 而非搜索命中（评审是写操作，搜索态下选项会被压缩到命中集合），
   * label 截前 40 字，完整正文进 `textValue` 让下拉搜索按全文匹配。
   */
  const reviewTargetOptions: AdminSelectOption[] = useMemo(() => {
    if (!reviewing) return [];
    return facts
      .filter((fact) => fact.id !== reviewing.factId)
      .map((fact) => ({
        value: fact.id,
        label: truncateLabel(fact.content, 40),
        textValue: fact.content,
      }));
  }, [facts, reviewing]);
  const reviewTargetValue = reviewing
    ? reviewTargetOptions.find((option) => option.value === reviewing.otherId) ?? null
    : null;

  const showReviewPanel = (filter === "review" || filter === "all") && reviews.length > 0;
  // review 段且有待评审时不显示空态：评审卡已占据该区。
  const showEmpty = groups.length === 0 && !(filter === "review" && reviews.length > 0);
  const emptyTitle =
    debounced !== ""
      ? t("pi.memory.emptyNoMatch")
      : filter === "all"
        ? t("pi.memory.emptyNothingYet")
        : t("pi.memory.emptyNothingHere");
  const emptyDescription =
    debounced !== ""
      ? t("pi.memory.emptyTryDifferent")
      : filter === "all"
        ? t("pi.memory.emptyAll")
        : filter === "current"
          ? t("pi.memory.emptyCurrent")
          : filter === "uncertain"
            ? t("pi.memory.emptyUncertain")
            : filter === "historical"
              ? t("pi.memory.emptyHistorical")
              : t("pi.memory.reviewsEmpty");

  const renderReviewPanel = () => (
    // §242 评审区：与下方列表留 32px，卡与卡之间 8px。
    <section className="mb-8 space-y-2">
      <h2 className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <GitCompare className="size-3.5" /> {t("pi.memory.reviews")} · {reviews.length}
      </h2>
      {reviews.map((review) => {
        // 两侧正文从全量 facts 里取，不用搜索命中：talorys 的评审卡由独立查询返回
        // 完整对象，搜索态下同样显示正文，不会退化成裸 id。
        const factSide = facts.find((f) => f.id === review.factId);
        const otherSide = facts.find((f) => f.id === review.otherId);
        // 评审行只带两个 id，没有「哪边更新」的语义；createdAt 是唯一可用依据，
        // 两侧相同（批量写入）或任一侧不在已加载范围时把 factId 侧算作新事实。
        const factIsNewer = factSide && otherSide ? factSide.createdAt >= otherSide.createdAt : true;
        const newerSide = factIsNewer ? factSide : otherSide;
        const olderSide = factIsNewer ? otherSide : factSide;
        const newerId = factIsNewer ? review.factId : review.otherId;
        const olderId = factIsNewer ? review.otherId : review.factId;
        return (
          <div key={review.id} className="rounded-xl border border-amber-500/40 bg-card px-4 py-3">
            {/* §248 reason 是卡片最上方一行小字；源码原样渲染，无 reason 时就是空行。 */}
            <p className="text-xs text-muted-foreground">{review.reason}</p>
            {/* 四个动作名都以发起评审的那条为主体（「对方」= 另一侧），而卡片标签按
                createdAt 排新/旧；两侧顺序相反时按钮读起来有歧义，这里标出主体是哪侧。 */}
            <dl className="mt-2 grid gap-1 text-sm">
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted-foreground">{t("pi.memory.newer")}</dt>
                <dd className="flex min-w-0 items-start gap-2">
                  <span className="min-w-0">
                    {newerSide ? newerSide.content : <span className="font-mono text-xs">#{newerId}</span>}
                  </span>
                  {newerId === review.factId ? (
                    <Badge tone="neutral" className="mt-0.5">{t("pi.memory.thisFact")}</Badge>
                  ) : null}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted-foreground">{t("pi.memory.older")}</dt>
                <dd className="flex min-w-0 items-start gap-2">
                  <span className="min-w-0">
                    {olderSide ? olderSide.content : <span className="font-mono text-xs">#{olderId}</span>}
                  </span>
                  {olderId === review.factId ? (
                    <Badge tone="neutral" className="mt-0.5">{t("pi.memory.thisFact")}</Badge>
                  ) : null}
                </dd>
              </div>
            </dl>
            {/* §259-272 四动作的排布：第一个 outline、推荐动作实心、倒数第二 outline、最后一个 ghost。
                microfeed 动作集不同域（B6）：把旧的转历史且保住双方正文的是 merge，占推荐位；
                discard 是不可逆物理删除，放末位并降为 ghost，和 talorys 把「丢弃新的」放末位一致。 */}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={resolvingId !== null}
                onClick={() => void resolveReview(review.id, "keep_both")}
              >
                {t("pi.memory.actionKeepBoth")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={resolvingId !== null}
                onClick={() => void resolveReview(review.id, "merge")}
              >
                {t("pi.memory.actionMerge")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={resolvingId !== null}
                onClick={() => void resolveReview(review.id, "replace")}
              >
                {t("pi.memory.actionReplace")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={resolvingId !== null}
                onClick={() => void resolveReview(review.id, "discard")}
              >
                {t("pi.memory.actionDiscard")}
              </Button>
            </div>
          </div>
        );
      })}
    </section>
  );

  const overLimit = (value: string) => value.length > PI_FACT_CONTENT_MAX;
  const counterClass = (value: string) =>
    cn("text-right text-xs", overLimit(value) ? "text-destructive" : "text-muted-foreground");

  return (
    // 布局偏离记录：原复刻 talorys §89 居中窄栏 `mx-auto max-w-3xl`，用户要求改为
    // 铺满整个详情页宽度 → 去掉 `max-w-3xl mx-auto`，填满 AdminShell 宽容器
    // （`max-w-[90rem]`），仅保留 padding。纵向节奏不变：各区块自己的 margin 控制
    // （§126 pb-6 / §104 mb-4 / §125 mb-6 / §242 mb-8 / §157 space-y-8），
    // 不用父级 gap —— 否则 5 个区块统一 20px，与源码的 24 / 24 / 32 分层不一样。
    <div className="w-full px-4 py-8 md:px-8">
      <PageHeader
        className="gap-4 pb-6"
        titleClassName="text-2xl"
        title={t("pi.memory.title")}
        description={`${t("pi.memory.description")} ${t("pi.memory.savedCount", {count: facts.length})}`}
        action={
          // talorys §99 用默认尺寸按钮（md：h-10 px-4），这里不传 size 取同一档。
          <Button type="button" onClick={openNewFact}>
            <Plus /> {t("pi.memory.newMemory")}
          </Button>
        }
      />

      <StatusTabs<FactFilter>
        className="mb-4"
        value={filter}
        onValueChange={setFilter}
        items={[
          // §106 只给 active / historical / review 挂 count，「全部」的条数看页头，不重复。
          {value: "all", label: t("pi.ui.filterAll")},
          {value: "current", label: t("pi.ui.filterCurrent"), count: counts.active},
          {value: "uncertain", label: t("pi.ui.filterUncertain"), count: counts.uncertain},
          {value: "historical", label: t("pi.ui.filterHistorical"), count: counts.historical},
          {value: "review", label: t("pi.ui.filterNeedsReview"), count: reviews.length},
        ]}
      />

      <div className="relative mb-6">
        <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("pi.memory.searchPlaceholder")}
          aria-label={t("pi.memory.searchPlaceholder")}
          className="pl-9"
        />
      </div>

      {loading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-16 w-full rounded-xl" />
          ))}
        </div>
      ) : loadFailed ? (
        <EmptyState
          icon={<Brain />}
          title={t("pi.memory.loadFailed")}
          description={t("common.networkError")}
          action={
            <Button type="button" variant="outline" onClick={() => void load()}>
              {t("common.retry")}
            </Button>
          }
        />
      ) : (
        <>
          {showReviewPanel ? renderReviewPanel() : null}
          {showEmpty ? (
            <EmptyState
              icon={<Brain />}
              title={emptyTitle}
              description={emptyDescription}
              action={
                filter === "all" && debounced === "" ? (
                  <Button type="button" variant="outline" onClick={openNewFact}>
                    {t("pi.memory.addFirst")}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="space-y-8">
              {groups.map(([category, list]) => {
                const ungrouped = category === UNGROUPED_KEY;
                const tone = ungrouped ? null : categoryTone(category);
                return (
                  <section key={category}>
                    {/* §160-161 分组标题：小号大写字 + 计数，计数不继承大写与字距。
                        分类按名字取固定色相，圆点与文字同色，扫列表时先认出分类。 */}
                    <h2 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      {tone ? (
                        <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} aria-hidden />
                      ) : null}
                      <span className={tone ? tone.text : undefined}>{ungrouped ? "—" : category}</span>
                      <span className="normal-case tracking-normal">· {list.length}</span>
                    </h2>
                    {/* §163 分组卡片：只有描边与分隔线，无阴影。 */}
                    <ul className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
                      {list.map(renderFact)}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* 新建与编辑共用同一个弹窗（talorys §365-428 MemoryEditor）：建的时候就填分类 /
          来源 / 状态，不用建完再点编辑补一遍。 */}
      <AdminDialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
        title={editor?.mode === "edit" ? t("pi.memory.edit") : t("pi.memory.newMemory")}
      >
        <div className="grid gap-3 p-4">
          <div className="grid gap-1.5">
            <Label htmlFor="pi-memory-fact-content">{t("pi.memory.fieldContent")}</Label>
            <Textarea
              id="pi-memory-fact-content"
              value={editor?.content ?? ""}
              onChange={(event) =>
                setEditor((cur) => (cur ? {...cur, content: event.target.value} : cur))
              }
              placeholder={t("pi.memory.contentPlaceholder")}
              maxLength={PI_FACT_CONTENT_MAX}
              rows={4}
              autoFocus
            />
            <p className={counterClass(editor?.content ?? "")}>
              {(editor?.content ?? "").length} / {PI_FACT_CONTENT_MAX}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="pi-memory-fact-category">{t("pi.memory.fieldCategory")}</Label>
              <Input
                id="pi-memory-fact-category"
                value={editor?.category ?? ""}
                maxLength={64}
                onChange={(event) =>
                  setEditor((cur) => (cur ? {...cur, category: event.target.value} : cur))
                }
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pi-memory-fact-source">{t("pi.memory.fieldSource")}</Label>
              <Input
                id="pi-memory-fact-source"
                value={editor?.source ?? ""}
                maxLength={64}
                onChange={(event) =>
                  setEditor((cur) => (cur ? {...cur, source: event.target.value} : cur))
                }
              />
            </div>
          </div>
          {/* category 是自由文本，下拉会砍掉存量自定义分类，这里给已有值做快捷填入；
              候选徽章用分组标题同款色相，点之前就知道它会落到哪个分组。 */}
          {categoryOptions.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {categoryOptions.map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setEditor((cur) => (cur ? {...cur, category: value} : cur))}
                >
                  <Badge className={cn("border", categoryTone(value).badge)}>{value}</Badge>
                </button>
              ))}
            </div>
          ) : null}
          {/* 来源的五个已知值同样给快捷填入，自定义值仍可直接输入；同色系不同档位彼此区分。 */}
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(SOURCE_KEYS) as (keyof typeof SOURCE_KEYS)[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setEditor((cur) => (cur ? {...cur, source: key} : cur))}
              >
                <Badge className={cn("border", SOURCE_TONES[key].badge)}>{t(SOURCE_KEYS[key])}</Badge>
              </button>
            ))}
          </div>
          <div className="grid gap-1.5">
            <Label>{t("pi.memory.fieldStatus")}</Label>
            {/* 状态三值走项目共用下拉：新建时选「待确认」直接落进待确认 tab，
                编辑时也能把已有事实改回当前有效或标为历史。 */}
            <AdminSelect
              ariaLabel={t("pi.memory.fieldStatus")}
              options={statusOptions}
              value={statusValue}
              onChange={(option) =>
                setEditor((cur) => (cur ? {...cur, status: option.value as PiFactStatus} : cur))
              }
            />
          </div>
          {/* 生效期只在新建态出现：编辑接口不收该字段，摆出来会让人以为改得动。 */}
          {editor !== null && editor.mode === "new" ? (
            <div className="grid gap-1.5">
              <Label htmlFor="pi-memory-fact-valid-from">{t("pi.memory.fieldValidFrom")}</Label>
              <Input
                id="pi-memory-fact-valid-from"
                type="date"
                value={editor.validFrom}
                onChange={(event) =>
                  setEditor((cur) =>
                    cur !== null && cur.mode === "new" ? {...cur, validFrom: event.target.value} : cur,
                  )
                }
              />
              <p className="text-xs text-muted-foreground">{t("pi.memory.fieldValidFromHint")}</p>
            </div>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-2 border-t px-4 py-3">
          <Button type="button" variant="ghost" onClick={() => setEditor(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            disabled={savingEditor || !editor?.content.trim() || overLimit(editor?.content ?? "")}
            onClick={() => void saveEditor()}
          >
            {editor?.mode === "edit" ? t("common.save") : t("pi.memory.create")}
          </Button>
        </div>
      </AdminDialog>

      <AdminDialog
        open={reviewing !== null}
        onOpenChange={(open) => {
          if (!open) setReviewing(null);
        }}
        title={t("pi.memory.reviewTitle")}
      >
        <div className="grid gap-3 p-4">
          <div className="grid gap-1.5">
            <Label>{t("pi.memory.reviewAgainst")}</Label>
            <AdminSelect
              ariaLabel={t("pi.memory.reviewAgainst")}
              placeholder={t("pi.memory.reviewAgainstPlaceholder")}
              options={reviewTargetOptions}
              value={reviewTargetValue}
              onChange={(option) =>
                setReviewing((cur) => (cur ? {...cur, otherId: option.value} : cur))
              }
            />
          </div>
          <div className="grid gap-1.5">
            <Label>{t("pi.memory.reviewRelationship")}</Label>
            <AdminSelect
              ariaLabel={t("pi.memory.reviewRelationship")}
              options={relationshipOptions}
              value={relationshipValue}
              onChange={(option) =>
                setReviewing((cur) =>
                  cur ? {...cur, relationship: option.value as PiFactRelationship} : cur,
                )
              }
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="pi-memory-review-reason">{t("pi.memory.reviewReason")}</Label>
            {/* reason 上限 500（piFactReviewCreateSchema.reason），超了后端直接 400。 */}
            <Textarea
              id="pi-memory-review-reason"
              value={reviewing?.reason ?? ""}
              onChange={(event) =>
                setReviewing((cur) => (cur ? {...cur, reason: event.target.value} : cur))
              }
              placeholder={t("pi.memory.reviewReasonPlaceholder")}
              maxLength={500}
              rows={3}
            />
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 border-t px-4 py-3">
          <Button type="button" variant="ghost" onClick={() => setReviewing(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            disabled={submittingReview || !reviewing?.otherId}
            onClick={() => void submitReview()}
          >
            {t("pi.memory.submitReview")}
          </Button>
        </div>
      </AdminDialog>

      <AdminDialog
        open={correcting !== null}
        onOpenChange={(open) => {
          if (!open) setCorrecting(null);
        }}
        title={t("pi.memory.correct")}
      >
        <div className="grid gap-3 p-4">
          <p className="text-sm text-muted-foreground">
            {t("pi.memory.correctExplain", {content: correcting?.original ?? ""})}
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor="pi-memory-correct-content">{t("pi.memory.fieldContent")}</Label>
            <Textarea
              id="pi-memory-correct-content"
              value={correcting?.text ?? ""}
              onChange={(event) =>
                setCorrecting((current) =>
                  current ? {...current, text: event.target.value} : current,
                )
              }
              maxLength={PI_FACT_CONTENT_MAX}
              rows={4}
            />
            <p className={counterClass(correcting?.text ?? "")}>
              {(correcting?.text ?? "").length} / {PI_FACT_CONTENT_MAX}
            </p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 border-t px-4 py-3">
          <Button type="button" variant="ghost" onClick={() => setCorrecting(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            disabled={
              busyId !== null ||
              correcting === null ||
              !correcting.text.trim() ||
              overLimit(correcting.text) ||
              // §348 与旧内容一致时不给保存：点了会白白新建一条同文历史行。
              correcting.text.trim() === correcting.original.trim()
            }
            onClick={() => void submitCorrection()}
          >
            {t("common.save")}
          </Button>
        </div>
      </AdminDialog>

      <PiDeleteDialog
        open={rowDeleteFact !== null}
        onOpenChange={(open) => {
          if (!open) setRowDeleteFact(null);
        }}
        title={t("pi.memory.deleteTitle")}
        description={t("pi.memory.deleteMessage", {
          title: rowDeleteFact?.content || rowDeleteFact?.id || "",
        })}
        actionLabel={t("pi.memory.remove")}
        busy={busyId !== null}
        onConfirm={() => {
          if (rowDeleteFact) void removeFact(rowDeleteFact.id);
        }}
      />
    </div>
  );
}
