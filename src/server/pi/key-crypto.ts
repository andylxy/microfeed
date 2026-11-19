/**
 * Pi 第三方 provider 密钥的加密封装（ADR-0082）。
 *
 * 复用 `cloud-usage/secret-crypto.ts` 的 `encryptSecret` / `decryptSecret`
 * （转发 `webhooks/crypto.ts` 的 AES-GCM，上游文件零改动），KEK 取
 * `UPLOAD_SIGNING_KEY`——`requiredSecrets()` 常驻绑定，本功能不新增环境变量。
 *
 * 明文只在写请求体里短暂出现：handler 收到后立即加密，库里只留密文 JSON
 * 三段（`ciphertext` / `iv` / `version`）与末四位 hint，读取路径只回 hint。
 */

import {decryptSecret, encryptSecret} from "@/server/cloud-usage/secret-crypto";
import {AppError} from "@/shared/errors";

/** 本模块只用到 KEK 一个绑定；窄接口让测试可传替身。 */
export interface ProviderKeyEnv {
  UPLOAD_SIGNING_KEY: string;
}

/** 加密结果：密文入库、hint 回显、明文不落任何持久化位置。 */
export interface EncryptedProviderKey {
  cipher: string;
  hint: string;
}

/** KEK 缺失只可能是绑定被破坏；写入直接报错，不写半条记录。 */
function encryptionKeyOf(env: ProviderKeyEnv): string {
  const key = env.UPLOAD_SIGNING_KEY;
  if (!key) throw new AppError("errors.cloudUsage.missingEncryptionKey");
  return key;
}

/**
 * 末四位提示：明文只在服务端参与计算，写入数据库的只有这四个字符。
 * 与 `token-store.ts` 的 `hintOf` 同形（`…` + 末 4 字符，长度 5）。
 */
export function providerKeyHint(plaintext: string): string {
  return `…${plaintext.slice(-4)}`;
}

/** 明文 → 密文 + hint。密文是 AES-GCM 三段 JSON，hint 长度 5。 */
export async function encryptProviderKey(
  env: ProviderKeyEnv,
  plaintext: string,
): Promise<EncryptedProviderKey> {
  const cipher = await encryptSecret(plaintext, encryptionKeyOf(env));
  return {cipher, hint: providerKeyHint(plaintext)};
}

/**
 * 密文 → 明文。密文形状非法（非 JSON / version≠1 / 缺 iv）时上游抛
 * `unsupportedSecretFormat`，AES-GCM 认证失败时抛底层错误——两者都向上抛，
 * 由装配层统一转成 `providerConfigInvalid`，fail-closed，不返回空 key。
 */
export function decryptProviderKey(
  env: ProviderKeyEnv,
  cipher: string,
): Promise<string> {
  return decryptSecret(cipher, encryptionKeyOf(env));
}
