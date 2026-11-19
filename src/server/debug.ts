/**
 * 全局诊断日志工具（server 层任意模块可用，不限于 Pi 助手）。
 *
 * 只在本机 dev 显式开启 `DEBUG=1`（或 `true`）时打印到 wrangler dev 控制台；
 * 生产未设 `DEBUG` 则完全静默（零日志、零运行时影响）。
 *
 * 安全：绝不打 API key 等敏感值。detail 里若出现 `apiKey`/`api_key` 键会被
 * `[redacted]` 替换（双保险——插桩点本就不传密钥）。
 *
 * 用法（插桩点）：`piDebug(env, "label", {key: value})`。
 * 注：函数名保留 piDebug 前缀以兼容既有插桩；如后续要通用化可加别名。
 */
export function piDebugEnabled(env: unknown): boolean {
  const record = env as Record<string, unknown> | null | undefined;
  if (!record) return false;
  const value = record["DEBUG"];
  return value === "1" || value === true;
}

/** 只在 `DEBUG=1` 时打印一条 `[pi-debug <iso>] <label> <json|string>`。 */
export function piDebug(env: unknown, label: string, detail?: unknown): void {
  if (!piDebugEnabled(env)) return;
  const stamp = new Date().toISOString();
  const payload =
    detail === undefined
      ? ""
      : typeof detail === "string"
        ? ` ${detail}`
        : ` ${JSON.stringify(detail, (_key, value) =>
            typeof value === "string" && /api[-_]?key/i.test(_key)
              ? "[redacted]"
              : value,
          )}`;
  // eslint-disable-next-line no-console
  console.log(`[pi-debug ${stamp}] ${label}${payload}`);
}
