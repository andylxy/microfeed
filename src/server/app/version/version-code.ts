/**
 * 版本号的纯计算（ADR-0019 / ADR-0020 / ADR-0021）。
 *
 * 这一份不读配置、不碰 D1、不引 Cache Storage，供只验证解析与分桶语义的
 * unit 测试直接引用；灰度地板与规则读取留在 `resolve.ts`。
 */

/** 整数比较，归一化到 -1 / 0 / 1（ADR-0019：不做点分号式比较）。 */
export function compareVersionCode(a: number, b: number): number {
  const left = Number.isFinite(a) ? a : 0;
  const right = Number.isFinite(b) ? b : 0;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * 把 `app-version` 请求头解析成整数 `versionCode`。
 *
 * 缺失、空、带符号或非整数一律返回 `null`。`null` 的含义是「客户端没给出可用的东西」，
 * 版本门会把它当作*低于地板*——但**仅当确实配置了地板时**（`minVersionCode > 0`）。
 * 没有地板时版本门完全关闭（票据 20），所以没带请求头的客户端不会因为版本旧而受罚；
 * 强制升级是靠*抬高地板*做到的（ADR-0020 / ADR-0021）。
 */
export function parseAppVersionCode(header: string | null): number | null {
  if (header === null) return null;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(value) ? value : null;
}

/** 设备 id 的确定性 0..99 分桶（FNV-1a 32-bit，仅后端使用）。 */
export function hashDevicePercent(deviceId: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < deviceId.length; i++) {
    hash ^= deviceId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 100;
}
