/**
 * agent 预设的 handler 层（ADR-0096；ADR-0098 加默认指针与首提交解析；
 * ADR-0099 默认助手改为一条可编辑的真实行）。
 *
 * 两件必须在 handler 做的事：
 * 1. 工具名白名单：`PI_TOOL_NAMES` 是 server 层真源，shared 的 Zod schema 不能向下
 *    依赖它。传已退役工具名（如 ADR-0091 删的判据工具）直接 400，不让坏数据进库——
 *    否则到了 configure() 阶段会被映射成空数组，工具全失。
 * 2. 默认行的守卫：当前默认行可以编辑人设与工具，但不能停用、不能删除；
 *    设为默认要求目标行已启用。
 */

import {AppError} from "@/shared/errors";
import {
  PI_TIME_TOOL_NAME,
  isSafePiProviderUrl,
  type PiAgentPreset,
  type PiToolCategory,
} from "@/shared/Pi";
import {
  piAgentPresetCreateSchema,
  piAgentPresetToggleSchema,
  piAgentPresetUpdateSchema,
  piBasePersonaUpdateSchema,
  piToolToggleSchema,
} from "@/shared/Pi";

import {readAgentIdentity} from "./agent-switch";
import {
  createAgentPreset,
  deleteAgentPreset,
  getAgentPreset,
  getDefaultAgentPreset,
  listAgentOptions,
  listAgentPresets,
  setDefaultAgentPreset,
  toggleAgentPreset,
  updateAgentPreset,
} from "./agent-preset-store";
import {getBasePersona, updateBasePersona} from "./base-persona-store";
import {PI_ERRORS} from "./errors";
import type {PiDb} from "./types";
import {
  getDisabledToolNames,
  listToolRegistry,
  readToolHeadersCipher,
  setToolEnabled,
  setToolKey,
  setToolBaseUrl,
  setToolHeaders,
} from "./tool-registry-store";
import {encryptProviderKey, type ProviderKeyEnv} from "./key-crypto";
import {
  PI_EXECUTOR_TOOL_NAMES,
  PI_TOOL_CATEGORIES,
  PI_TOOL_NAMES,
  SYSTEM_PROMPT,
  hasExternalToolConfig,
  piToolConfigRequirement,
  piToolMeta,
} from "./tools/registry";

/** 23 个唯一工具名 = 对话 22 ∪ 执行器 5 去重 4；名单只在这里合一次。 */
const ALLOWED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...PI_TOOL_NAMES,
  ...PI_EXECUTOR_TOOL_NAMES,
]);

function assertToolNames(toolNames: readonly string[]): void {
  if (new Set(toolNames).size !== toolNames.length) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  for (const name of toolNames) {
    if (!ALLOWED_TOOL_NAMES.has(name)) {
      throw new AppError(PI_ERRORS.invalidInput, 400);
    }
  }
}

/**
 * 连接配置写端点的名字校验（用户 2026-11-27「结构统一」）：只认 22 个对话工具，
 * 执行器专用名（如 `writeTaskUpdate`）一律 400。
 *
 * 这里**不**查 `PI_TOOL_CONFIG_REQUIREMENTS`：那份清单表示「工具源码是否消费该配置」，
 * 用于装配门控与 UI 标注；所有工具都有同构输入位置且都能保存，写端点不应按声明拦截。
 */
function assertConversationToolName(name: string): void {
  if (name === "" || !(PI_TOOL_NAMES as readonly string[]).includes(name)) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
}

/**
 * 管理页展示用的「可用工具」条目：从 `piToolMeta` 现算的元数据 + 全局启用位合并而成。
 * 与 tools 页 {@link listPiToolsHandler} 共用同一真源（`piToolMeta` + `pi_tool_registry`），
 * 保证两页永远同一口径；差别仅在 agents 页过滤掉禁用项、tools 页保留全部供超管重新启用。
 */
export interface PiAvailableTool {
  name: string;
  description: string;
  category: PiToolCategory;
}

/**
 * 可读工具元数据 `piToolMeta()` + 启停位合并的公共实现。
 *
 * 只下发 `enabled=true` 的工具：全局启用关闭后任何 agent 都见不到，故未启用的工具既不出现在
 * tools 页管理列表的「可选」集合，也不出现在 agents 页编辑弹窗的勾选集合（用户拍板）。
 * 分类与规范顺序都从 `PI_TOOL_CATEGORIES` 派生；`writeTaskUpdate` 只在执行器白名单、
 * 不在 `piToolMeta`（对话 22），自然不会出现在任何管理界面。
 */
async function listAvailableTools(db: PiDb): Promise<{
  tools: PiAvailableTool[];
  categoryOrder: PiToolCategory[];
}> {
  const [meta, disabled] = await Promise.all([
    Promise.resolve(piToolMeta()),
    getDisabledToolNames(db),
  ]);
  return {
    tools: meta
      .filter((tool) => !disabled.has(tool.name))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        category: tool.category,
      })),
    categoryOrder: PI_TOOL_CATEGORIES.map((category) => category.key),
  };
}

/**
 * 管理页列表（ADR-0099）：全部是库内真实行，含默认助手行（`default_key='default'`）。
 * 默认行与普通行的差别只在「不能停用、不能删除」，人设与工具照常可改。
 *
 * 底座人设不在此下发：拆独立页后由 {@link getBasePersonaHandler} 专供 `pi/base-persona`
 * 页读取，agents 页只管每条预设 CRUD，职责分离。
 *
 * `availableTools` 是「新建/编辑预设时可勾选的对话工具」，按用户 2026-11-26 拍板等于
 * tools 页全局启用的工具（含分类），不是写入校验白名单 `ALLOWED_TOOL_NAMES`——后者含
 * 执行器专用名，若下发会让用户勾到切 agent 即 400 的 `writeTaskUpdate`。
 */
export async function listAgentPresetsHandler(db: PiDb) {
  const [entries, available] = await Promise.all([
    listAgentPresets(db),
    listAvailableTools(db),
  ]);
  return {
    entries,
    availableTools: available.tools,
    categoryOrder: available.categoryOrder,
  };
}

/**
 * 保存共享底座人设（ADR-0100）：UPSERT 单行 `pi_agent_base_persona`。
 *
 * 空串合法 = 管理员主动清空底座（此后所有 agent 只用各自附加段）。写入后下一次
 * `installPiTools` 装配即读新值，无需重新部署。
 */
export async function updateBasePersonaHandler(
  db: PiDb,
  body: unknown,
): Promise<void> {
  const parsed = piBasePersonaUpdateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  await updateBasePersona(db, parsed.data.instructions);
}

/**
 * 底座页独立读：返回当前生效底座，供 `pi/base-persona` 页加载。
 *
 * 回落规则与运行时注入一致（库值优先、`?? SYSTEM_PROMPT`，见 ADR-0100 D2）。拆页后
 * 底座管理自成页面，不再借 agents 列表顺带取底座，故单开这一只读 handler，由
 * `GET /ajax/pi/base-persona`（守 content:pi-agents:read，仅超管）调用。
 * 返回形态 `{basePrompt}`，与保存端点的 `{ok}` 区分。
 */
export async function getBasePersonaHandler(db: PiDb) {
  const basePrompt = (await getBasePersona(db)) ?? SYSTEM_PROMPT;
  return {basePrompt};
}

/**
 * 工具管理页列表（用户 2026-11-26 全局启用 + 分组树按分类加载）：22 个对话工具的
 * name + description + category + 启停位 + 是否与执行器共享 + 外置配置状态。
 *
 * name/description/category/sharedWithExecutor 从 builder 现算（`piToolMeta`，定义期不触库；
 * category 由 `PI_TOOL_CATEGORIES` 派生，sharedWithExecutor 由两份名单交集派生），启停位与
 * key hint + url + header 名字清单从 `pi_tool_registry` 读（库无行的工具默认启用）。两份按
 * name 合并成一份下发，管理页不必自己 join。只含对话 22 个——执行器 5 个不纳入（分叉②
 * 拍板：cron 最小权限路径不动）。
 * ADR-0102：needsKey 从 `PI_TOOL_CONFIG_REQUIREMENTS` 查，hint 只回末四位，密文/明文永不进响应。
 * ADR-0103：needsUrl/baseUrl 明文可回显，headersMode/headersNames 只回名字清单，header 值
 * 密文/明文永不进响应。
 *
 * `categoryOrder` 是分类的规范顺序（直接取 `PI_TOOL_CATEGORIES` 的 key 序），让前端树按
 * 真源顺序排，与 entries 的行到达顺序无关。
 */
export async function listPiToolsHandler(db: PiDb) {
  const [meta, rows] = await Promise.all([
    Promise.resolve(piToolMeta()),
    listToolRegistry(db),
  ]);
  const rowByName = new Map(rows.map((row) => [row.name, row]));
  return {
    categoryOrder: PI_TOOL_CATEGORIES.map((category) => category.key),
    entries: meta.map((tool) => {
      const req = piToolConfigRequirement(tool.name);
      const row = rowByName.get(tool.name);
      return {
        name: tool.name,
        description: tool.description,
        category: tool.category,
        // 库无行 = 从未切换过 = 默认启用，与装配过滤的回落口径一致。
        enabled: row?.enabled ?? true,
        sharedWithExecutor: tool.sharedWithExecutor,
        // ADR-0102 / ADR-0106：三属性必填后，needsKey 取 `key === true`（false = 工具源码
        // 不读 api_key_cipher）。apiKeyHint 只回末四位，密文/明文不进响应。
        needsKey: req?.key === true,
        apiKeyHint: row?.apiKeyHint ?? "",
        // ADR-0103：url 外置（明文可回显）+ header 名字清单（值不返）。
        // 只要 headers 不是 false（optional / required）就开放填写入口——可选声明下
        // 「不填」是合法状态，门控只对「填了却解不开」fail-closed。
        needsUrl: req?.url === true,
        baseUrl: row?.baseUrl ?? "",
        headersMode: req !== undefined && req.headers !== false ? req.headers : null,
        headersNames: row?.headersNames ?? [],
        // ADR-0104：前端据此决定渲染「连接配置」卡片还是「内置数据工具」说明。
        // 放在服务端算，避免三处 needsX 的 or 判断散落到组件里跟清单脱节。
        hasExternalConfig: hasExternalToolConfig(req),
      };
    }),
  };
}

/**
 * 切换工具全局启用（用户 2026-11-26）：写 `pi_tool_registry` 启用位，下一次
 * `installPiTools` 装配即生效（新建 DO 实例），免部署。
 *
 * `timeNow` 拒禁（分叉③拍板）：共享底座 `SYSTEM_PROMPT` 把时间口径锚在它上，禁了会让
 * 底座文本「必须先调时间工具」自相矛盾，故锁定常开。`assertToolNames` 那套 22 名单校验
 * 不管这里——本端点只认对话 22 个，传执行器专用名（如 writeTaskUpdate）或未知名一律 400。
 */
export async function togglePiToolHandler(
  db: PiDb,
  name: string,
  body: unknown,
): Promise<void> {
  if (!name) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piToolToggleSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  if (name === PI_TIME_TOOL_NAME && !parsed.data.enabled) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const known = new Set<string>(PI_TOOL_NAMES);
  if (!known.has(name)) throw new AppError(PI_ERRORS.invalidInput, 400);
  await setToolEnabled(db, name, parsed.data.enabled);
}

/** 外置配置文本（key / url / 单个 header 值）的长度上限：三者同属一行短配置，共用一个界。 */
const TOOL_CONFIG_TEXT_MAX = 512;
/** header 名字合法性：RFC 7230 token 字符（不含空格/冒号/换行，防注入）。 */
const HEADER_NAME_RE = /^[A-Za-z0-9-_]+$/;
/**
 * 需要显式拒的名字：`__proto__` 能过 token 正则，但赋给普通对象会命中原型 setter、静默写不进去
 * （接口回 200、库里没这个头）。它不是任何真实服务用的 header 名，直接 400。
 */
const RESERVED_HEADER_NAMES = new Set(["__proto__"]);
/** 单工具最多 header 数上限（防超量请求体）。 */
const MAX_TOOL_HEADERS = 20;

/**
 * 写工具的密钥（ADR-0102）：明文只在本次请求体里出现，handler 收到立即 AES-GCM 加密，
 * 库里只留密文 + 末四位 hint，明文不落任何持久位置。
 *
 * 接受全部 22 个对话工具（用户 2026-11-27「结构统一」：每个工具都有同构输入位置且能保存）。
 * `PI_TOOL_CONFIG_REQUIREMENTS` 只表示工具是否消费该配置，不限制写入；不消费的工具填写后
 * 正常入库，但运行时不读取，UI 会标注。空串同样 400（写端点不做「空 = 不改」的隐式语义）。
 *
 * 返回末四位 hint 供前端就地更新回显：hint 的形（`…` + 末 4 字符）由服务端
 * `providerKeyHint` 决定，前端复算一遍会在两边格式改动时静默漂移。
 */
export async function setPiToolKeyHandler(
  db: PiDb,
  env: ProviderKeyEnv,
  name: string,
  body: unknown,
): Promise<{hint: string}> {
  assertConversationToolName(name);
  const apiKey = (body as {apiKey?: unknown} | null)?.apiKey;
  if (typeof apiKey !== "string" || apiKey.trim() === "" || apiKey.length > TOOL_CONFIG_TEXT_MAX) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const encrypted = await encryptProviderKey(env, apiKey.trim());
  await setToolKey(db, name, encrypted);
  return {hint: encrypted.hint};
}

/**
 * 写工具的外置 url（ADR-0103）：明文列，仅接受 https（复用 `isSafePiProviderUrl` 做
 * SSRF 校验，非 https 直接 400——url 参与网络请求，红线不放松）。
 *
 * 接受全部 22 个对话工具（结构统一），不消费 url 的工具填写后仅入库、运行时不读取。
 * 空串与非 https 同样 400（管理页留空时不发请求）。
 */
export async function setPiToolUrlHandler(
  db: PiDb,
  name: string,
  body: unknown,
): Promise<void> {
  assertConversationToolName(name);
  const url = (body as {url?: unknown} | null)?.url;
  if (typeof url !== "string" || url.trim() === "" || url.length > TOOL_CONFIG_TEXT_MAX) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const trimmed = url.trim();
  if (!isSafePiProviderUrl(trimmed)) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  await setToolBaseUrl(db, name, trimmed);
}

/**
 * 写工具的自定义请求头（ADR-0103）：body `{headers?: {名字: 值}, remove?: [名字]}`，每个
 * **值**立即 AES-GCM 加密，库只留 `headers_cipher`（`{名字: 密文}` JSON），值明文不落
 * 库/日志/响应。
 *
 * **合并写**（加/改不改动其它头，`remove` 显式删）：header 值存的是密文、不回显明文，
 * 若按整组覆盖写，管理员只想加一个新头时无法把原有头的值一起提交回来，原有的头会被
 * 静默删掉。合并语义让「没提交的名字」原样保留。
 *
 * 接受全部 22 个对话工具（结构统一），不消费 headers 的工具填写后仅入库、运行时不读取。
 * 名字须符合 RFC 7230 token（防 header 注入），值长度上限同 key，单工具总数上限 20。
 * 返回合并后的名字清单供前端就地更新回显。
 */
export async function setPiToolHeadersHandler(
  db: PiDb,
  env: ProviderKeyEnv,
  name: string,
  body: unknown,
): Promise<{headersNames: string[]}> {
  assertConversationToolName(name);
  const payload = body as {headers?: unknown; remove?: unknown} | null;
  const raw = payload?.headers ?? {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const remove = payload?.remove ?? [];
  if (!Array.isArray(remove) || remove.some((item) => typeof item !== "string")) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length === 0 && remove.length === 0) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const stored = await readToolHeadersCipher(db, name);
  const cipherByName: Record<string, string> =
    stored === null || stored === "" ? {} : JSON.parse(stored) as Record<string, string>;
  for (const headerName of remove as string[]) {
    if (!HEADER_NAME_RE.test(headerName) || RESERVED_HEADER_NAMES.has(headerName)) {
      throw new AppError(PI_ERRORS.invalidInput, 400);
    }
    delete cipherByName[headerName];
  }
  for (const [headerName, value] of entries) {
    if (!HEADER_NAME_RE.test(headerName) || RESERVED_HEADER_NAMES.has(headerName)) {
      throw new AppError(PI_ERRORS.invalidInput, 400);
    }
    if (typeof value !== "string" || value === "" || value.length > TOOL_CONFIG_TEXT_MAX) {
      throw new AppError(PI_ERRORS.invalidInput, 400);
    }
    cipherByName[headerName] = (await encryptProviderKey(env, value)).cipher;
  }
  const headersNames = Object.keys(cipherByName);
  if (headersNames.length > MAX_TOOL_HEADERS) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  // 全删光时写空串：读路径把 null 与空串都当「未配置」，装配门控据此判定 required 缺失。
  await setToolHeaders(db, name, headersNames.length === 0 ? "" : JSON.stringify(cipherByName));
  return {headersNames};
}

/**
 * 对话页 agent 下拉（ADR-0097）：只返 `{id, name, description}`。
 *
 * 与 {@link listAgentPresetsHandler} 分开：那份带人设与 23 个工具名，只有
 * `content:pi-agents:read` 能读；本份守 `content:pi-chat:read`，编辑角色可用。
 * 列表不含默认行（ADR-0099）——它由下拉首项「默认助手」代表。
 */
export async function listAgentOptionsHandler(db: PiDb) {
  return {entries: await listAgentOptions(db)};
}

export async function createAgentPresetHandler(
  db: PiDb,
  body: unknown,
) {
  const parsed = piAgentPresetCreateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  assertToolNames(parsed.data.toolNames);
  return createAgentPreset(db, {
    name: parsed.data.name,
    description: parsed.data.description ?? "",
    instructions: parsed.data.instructions,
    toolNames: parsed.data.toolNames,
    enabled: parsed.data.enabled ?? true,
  });
}

export async function updateAgentPresetHandler(
  db: PiDb,
  id: string,
  body: unknown,
) {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piAgentPresetUpdateSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  if (parsed.data.toolNames) assertToolNames(parsed.data.toolNames);
  const updated = await updateAgentPreset(db, id, {
    name: parsed.data.name,
    description: parsed.data.description,
    instructions: parsed.data.instructions,
    toolNames: parsed.data.toolNames,
    enabled: parsed.data.enabled,
  });
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

export async function toggleAgentPresetHandler(
  db: PiDb,
  id: string,
  body: unknown,
) {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const parsed = piAgentPresetToggleSchema.safeParse(body);
  if (!parsed.success) throw new AppError(PI_ERRORS.invalidInput, 400);
  const current = await getAgentPreset(db, id);
  if (!current) throw new AppError(PI_ERRORS.notFound, 404);
  // 停用默认行会让「默认助手」指向一条不可用的预设，要求先把默认换到别处。
  if (current.isDefault && !parsed.data.enabled) {
    throw new AppError(PI_ERRORS.invalidInput, 400);
  }
  const updated = await toggleAgentPreset(db, id, parsed.data.enabled);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

export async function deleteAgentPresetHandler(
  db: PiDb,
  id: string,
): Promise<{deleted: true}> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const current = await getAgentPreset(db, id);
  if (!current) throw new AppError(PI_ERRORS.notFound, 404);
  // 删默认会让新会话的默认身份无提示地消失，先把默认换到别处。
  if (current.isDefault) throw new AppError(PI_ERRORS.invalidInput, 400);
  const deleted = await deleteAgentPreset(db, id);
  if (!deleted) throw new AppError(PI_ERRORS.notFound, 404);
  return {deleted: true};
}

/** 设为全局默认（ADR-0098 D2）：目标必须存在且已启用。 */
export async function setDefaultAgentPresetHandler(
  db: PiDb,
  id: string,
): Promise<PiAgentPreset> {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const target = await getAgentPreset(db, id);
  if (!target) throw new AppError(PI_ERRORS.notFound, 404);
  if (!target.enabled) throw new AppError(PI_ERRORS.invalidInput, 400);
  const updated = await setDefaultAgentPreset(db, id);
  if (!updated) throw new AppError(PI_ERRORS.notFound, 404);
  return updated;
}

/** 供切换端点读配置；空 id / 不存在的预设都 fast-fail。 */
export async function requireAgentPreset(
  db: PiDb,
  id: string,
) {
  if (!id) throw new AppError(PI_ERRORS.invalidInput, 400);
  const preset = await getAgentPreset(db, id);
  if (!preset) throw new AppError(PI_ERRORS.notFound, 404);
  if (!preset.enabled) throw new AppError(PI_ERRORS.invalidInput, 400);
  return preset;
}

/** DO 侧的 `setAgent` 形状；只声明本模块用到的签名，不依赖 workers 类型。 */
export interface AgentSetter {
  setAgent(ownerUserId: string, sessionId: string, preset: PiAgentPreset): Promise<void>;
}

/**
 * 新建会话首条消息前套全局默认（ADR-0098 D4）。
 *
 * 调用方已确认 `pi_session.last_operation_id` 为空；这里再查一次身份记录：
 * 切过 agent 的会话直接返回，不覆盖用户的选择。没有默认预设时什么都不做，
 * 会话继续用代码内置默认（底座 + 全量工具）。
 */
export async function applyDefaultAgentIfNeeded(
  db: PiDb,
  ownerUserId: string,
  sessionId: string,
  stub: AgentSetter,
): Promise<void> {
  const identity = await readAgentIdentity(db, ownerUserId, sessionId);
  if (identity) return;
  const preset = await getDefaultAgentPreset(db);
  if (!preset || !preset.enabled) return;
  await stub.setAgent(ownerUserId, sessionId, preset);
}
