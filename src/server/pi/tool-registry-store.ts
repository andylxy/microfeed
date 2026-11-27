/**
 * Pi 工具全局启停存储层（用户 2026-11-26 拍板「先做工具」）。
 *
 * 配置表 `pi_tool_registry`（name 主键 = 对话工具名），存每个对话工具的全局启停位。
 * 库无行时由调用方回落「启用」——本文件读侧对缺行返回 null / 空，由装配层决定回落，
 * 与底座人设（base-persona-store）的「无行回落常量」同款思路。
 *
 * description **不存库**：工具名与描述的唯一真源是各工具 builder（`defineTool`），
 * 展示时由 registry 层现算，本表只存启停位这一个真源，避免两处维护描述文本分叉。
 *
 * ADR-0102：另加两列 `api_key_cipher` / `api_key_hint` 存需要 key 的工具的密钥
 * （加密存、只回末四位 hint），明文不落库；当前无工具声明 key，该能力是预留。
 *
 * ADR-0103：另加 `base_url`（明文，仅 https）/ `headers_cipher`（值密文）两列外置 url 与
 * 自定义 header；ext1-10 通用兜底槽（本文件不读写）。
 *
 * header 的名字**不单独存列**：`headers_cipher` 就是 `{名字: 单值密文}` JSON，键即名字，
 * 回显时直接读键。名字单独存一份会让「名字清单」与密文对象有机会不一致，两种真源并存。
 * key 的末四位 hint 则必须存——那是一段明文摘要，不落库就只能靠 KEK 解密才能算出来。
 *
 * 执行器 5 工具不进本表（方案分叉②拍板）：执行器是无人监督跑的 cron 最小权限路径
 * （ADR-0091），有自己的白名单装配（executorToolset），不按本表过滤。
 *
 * 写权限在 handler 层按 `content:pi-agents:manage` 守卫，本文件只负责读写与密文解密
 * （`readToolRequestHeaders`），不掺业务规则。
 */

import {nowIso} from "./store";
import type {PiDb} from "./types";
import {decryptProviderKey, type EncryptedProviderKey, type ProviderKeyEnv} from "./key-crypto";

/** 管理页列表行：工具名 + 启停位 + key 末四位提示 + url 明文 + header 名字清单。description 由 registry 层 join 进来，不落库。 */
export interface PiToolRegistryRow {
  readonly name: string;
  readonly enabled: boolean;
  readonly updatedAt: string;
  /** ADR-0102：密钥末四位提示（只回显，不返密文/明文）。 */
  readonly apiKeyHint: string;
  /** ADR-0103：外置 url（明文，仅 https；空 = 未配置，工具内回落代码默认）。 */
  readonly baseUrl: string;
  /** ADR-0103：已配置的 header 名字（从 `headers_cipher` 的键派生，值不出服务端）。 */
  readonly headersNames: string[];
}

/**
 * `headers_cipher` 的键即 header 名字（值不进前端）。坏 JSON 就抛——写路径只由
 * `setToolHeaders` 用 `JSON.stringify` 落库，解析失败说明库里数据被外部改坏，
 * 就地炸比让管理页显示一份假清单好。
 */
function headerNamesOf(cipher: string | null): string[] {
  if (cipher === null || cipher === "") return [];
  return Object.keys(JSON.parse(cipher) as Record<string, string>);
}

/**
 * 读全量启停位 + key hint + url + header 名字清单。库无行返回空数组（调用方把「没行」当
 * 「全部启用」）。只反映显式写入过的工具；没写入过的工具默认启用，无需占行。
 */
export async function listToolRegistry(db: PiDb): Promise<PiToolRegistryRow[]> {
  const result = await db.prepare(
    "SELECT name, enabled, updated_at, api_key_hint, base_url, headers_cipher " +
      "FROM pi_tool_registry ORDER BY name ASC",
  ).all();
  return result.results.map((row) => ({
    name: String(row.name),
    enabled: Number(row.enabled) === 1,
    updatedAt: String(row.updated_at),
    apiKeyHint: typeof row.api_key_hint === "string" ? row.api_key_hint : "",
    baseUrl: typeof row.base_url === "string" ? row.base_url : "",
    headersNames: headerNamesOf(
      typeof row.headers_cipher === "string" ? row.headers_cipher : null,
    ),
  }));
}

/**
 * 装配过滤用的禁用名单（`installPiTools` 每次装配读一次）。
 *
 * 返回 `enabled = 0` 的工具名集合；空集 = 全部启用（含「表里还没行」的初始态）。
 * 装配层据此把禁用工具排除出 registry，全站所有 agent 即见不到。
 */
export async function getDisabledToolNames(db: PiDb): Promise<Set<string>> {
  const result = await db.prepare(
    "SELECT name FROM pi_tool_registry WHERE enabled = 0",
  ).all();
  return new Set(result.results.map((row) => String(row.name)));
}

/**
 * 切换单个工具的启停位。UPSERT 单行（name 主键），只动 enabled 与 updated_at。
 *
 * 幂等：重复写同一个 enabled 值无害（覆盖同值）。行是否存在都落到目标态。
 */
export async function setToolEnabled(
  db: PiDb,
  name: string,
  enabled: boolean,
): Promise<void> {
  await db.prepare(
    "INSERT INTO pi_tool_registry (name, enabled, updated_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, " +
      "updated_at = excluded.updated_at",
  ).bind(name, enabled ? 1 : 0, nowIso()).run();
}

/**
 * 按工具名点查密钥密文（ADR-0102）。只供装配门控读取，密文不出服务端。
 * 无行或 NULL 返回 null（= 未配置 key）。d1scan:ignore 主键点查，扫描 1 行。
 */
export async function readToolKeyCipher(
  db: PiDb,
  name: string,
): Promise<string | null> {
  const row = await db.prepare(
    "SELECT api_key_cipher FROM pi_tool_registry WHERE name = ?",
  ).bind(name).first();
  const cipher = row?.["api_key_cipher"];
  return typeof cipher === "string" ? cipher : null;
}

/**
 * 写工具的密钥（ADR-0102）。UPSERT 单行（name 主键），同时保证行存在（首次配 key 的工具
 * 可能还没有启停行）。参数直接收 `encryptProviderKey` 的产物：密文与 hint 必须同源，
 * 拆成两个裸 string 传就有机会把 A 的密文配上 B 的 hint。
 */
export async function setToolKey(
  db: PiDb,
  name: string,
  encrypted: EncryptedProviderKey,
): Promise<void> {
  await db.prepare(
    "INSERT INTO pi_tool_registry (name, enabled, updated_at, api_key_cipher, api_key_hint) " +
      "VALUES (?, 1, ?, ?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET api_key_cipher = excluded.api_key_cipher, " +
      "api_key_hint = excluded.api_key_hint, updated_at = excluded.updated_at",
  ).bind(name, nowIso(), encrypted.cipher, encrypted.hint).run();
}

/**
 * 按工具名点查外置 url（ADR-0103）。明文列，供工具 execute 读（空 → 回落代码默认值）
 * 与装配门控复查（非空但非 https → 跳过）。无行或 NULL 返回 null。
 * d1scan:ignore 主键点查，扫描 1 行。
 */
export async function readToolBaseUrl(
  db: PiDb,
  name: string,
): Promise<string | null> {
  const row = await db.prepare(
    "SELECT base_url FROM pi_tool_registry WHERE name = ?",
  ).bind(name).first();
  const url = row?.["base_url"];
  return typeof url === "string" ? url : null;
}

/**
 * 写工具的 url（ADR-0103）。UPSERT 单行（name 主键），只动 base_url 列。
 * url 由调用方 handler 校验 https 后才传进来；明文列（url 非机密、需参与 SSRF 校验）。
 */
export async function setToolBaseUrl(
  db: PiDb,
  name: string,
  url: string,
): Promise<void> {
  await db.prepare(
    "INSERT INTO pi_tool_registry (name, enabled, updated_at, base_url) " +
      "VALUES (?, 1, ?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET base_url = excluded.base_url, " +
      "updated_at = excluded.updated_at",
  ).bind(name, nowIso(), url).run();
}

/**
 * 按工具名点查 header 密文（ADR-0103）。只供装配门控与工具 execute 读取，密文不出服务端。
 * 无行或 NULL 返回 null（= 未配置 headers）。d1scan:ignore 主键点查，扫描 1 行。
 */
export async function readToolHeadersCipher(
  db: PiDb,
  name: string,
): Promise<string | null> {
  const row = await db.prepare(
    "SELECT headers_cipher FROM pi_tool_registry WHERE name = ?",
  ).bind(name).first();
  const cipher = row?.["headers_cipher"];
  return typeof cipher === "string" ? cipher : null;
}

/**
 * 写工具的 header 密文（ADR-0103）。UPSERT 单行（name 主键），只动 `headers_cipher` 一列。
 * 收 handler 已逐值加密好的 `{名字: 密文}` JSON——明文值从不经过本函数。
 */
export async function setToolHeaders(
  db: PiDb,
  name: string,
  cipher: string,
): Promise<void> {
  await db.prepare(
    "INSERT INTO pi_tool_registry (name, enabled, updated_at, headers_cipher) " +
      "VALUES (?, 1, ?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET headers_cipher = excluded.headers_cipher, " +
      "updated_at = excluded.updated_at",
  ).bind(name, nowIso(), cipher).run();
}

/**
 * 把 `{header名: 单值密文}` JSON 逐值解密成可直接交给 `fetch` 的扁平对象（ADR-0103）。
 *
 * 装配门控（验证「填了能不能解」）与工具 execute 共用这一份实现，两处各自写一遍循环就会
 * 在「哪些情况算坏」上慢慢分叉。
 *
 * 不走 try/catch：解密失败说明 KEK 变了或密文坏了，装配门控已 fail-closed 跳过该工具，
 * 能走到 execute 就是装配后环境被换掉——此时静默降级成空头会让请求带着错误鉴权发出去，
 * 直接抛错更符合 fast-fail。
 */
export async function decryptToolHeaders(
  env: ProviderKeyEnv,
  cipher: string,
): Promise<Record<string, string>> {
  const cipherByName = JSON.parse(cipher) as Record<string, string>;
  const plain: Record<string, string> = {};
  for (const [headerName, value] of Object.entries(cipherByName)) {
    plain[headerName] = await decryptProviderKey(env, value);
  }
  return plain;
}

/**
 * 读工具的自定义请求头**明文**（ADR-0103），供工具 `execute` 拼进 `fetch` 的 `headers`。
 *
 * 库里存的是 `{header名: 单值密文}` JSON（明文值从不落库）；未配置返回空对象
 * （`optional` 声明下这是合法状态）。
 */
export async function readToolRequestHeaders(
  db: PiDb,
  env: ProviderKeyEnv,
  name: string,
): Promise<Record<string, string>> {
  const cipher = await readToolHeadersCipher(db, name);
  if (cipher === null || cipher === "") return {};
  return decryptToolHeaders(env, cipher);
}
