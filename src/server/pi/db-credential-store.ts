/**
 * 基于 D1 密文行的 SDK CredentialStore（ADR-0082 D3）。
 *
 * SDK 在每次模型请求前按 provider id 调 `read(providerId)`；本项目 provider
 * 行 id 就是 credential 的 key，密文存在该行的 `api_key_cipher`。`read` 点查
 * 1 行 → 用 KEK 解密 → 返回 `{type:"api_key", key}`，靠 credential.key 优先级
 * 绕过 `env[api_key_ref]`（SDK `auth/helpers.js:18-20`）。
 *
 * 明文只在 SDK 内存里存在，不写日志、不进响应、不落任何持久位置。
 * `modify` / `delete` 为接口完整性实现：本项目 key 写入走 provider CRUD
 * （store.ts），SDK 的 OAuth refresh 不会作用到 api_key 型 provider，
 * 故这两个方法正常路径不会被调用；跨进程互斥锁本次不实现（ADR-0082 未决项 C2）。
 */

import type {
  Credential,
  CredentialInfo,
  CredentialStore,
} from "@earendil-works/pi-ai";

import {AppError} from "@/shared/errors";
import type {ProviderKeyEnv} from "./key-crypto";
import {decryptProviderKey} from "./key-crypto";
import {readProviderKeyCipher} from "./store";
import type {PiDb} from "./types";
import {PI_ERRORS} from "./errors";

/**
 * SDK 抛 auth 错时统一转成 pi 模块的 providerConfigInvalid：
 * 解密失败（坏密文 / 错 KEK）fail-closed，不把空 key 交给上游。
 */
function asProviderError(cause: unknown): AppError {
  return new AppError(PI_ERRORS.providerConfigInvalid, 500, {
    reason: cause instanceof Error ? cause.message : "credential decrypt failed",
  });
}

export function createDbCredentialStore(db: PiDb, env: ProviderKeyEnv): CredentialStore {
  return {
    async read(providerId: string): Promise<Credential | undefined> {
      const cipher = await readProviderKeyCipher(db, providerId);
      if (cipher === null || cipher === "") return undefined;
      try {
        const key = await decryptProviderKey(env, cipher);
        return {type: "api_key", key};
      } catch (error) {
        throw asProviderError(error);
      }
    },

    async list(): Promise<readonly CredentialInfo[]> {
      // 元数据枚举（不含 key）：SDK 状态显示用。本项目不枚举，返回空表；
      // 需要时可按 listAiProviders(enabledOnly) 产 providerId 列表（不含 secret）。
      return [];
    },

    async modify(): Promise<Credential | undefined> {
      // key 写入统一走 provider CRUD（store.ts 的 create/update + key-crypto），
      // 不经 SDK 的 modify；api_key 型 provider 没有 OAuth refresh 路径。
      throw new AppError(PI_ERRORS.providerConfigInvalid, 500, {
        reason: "credential modify is not supported; use provider CRUD",
      });
    },

    async delete(): Promise<void> {
      // 密钥只随 provider 行物理删除（deleteAiProvider）一并清除；换 key 走
      // update 传新 apiKey 重新加密覆盖。这里不单独删 key，故不实现。
      throw new AppError(PI_ERRORS.providerConfigInvalid, 500, {
        reason: "credential delete is not supported; use provider CRUD",
      });
    },
  };
}
