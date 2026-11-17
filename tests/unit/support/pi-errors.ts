import {expect} from "vitest";

import {AppError} from "@/shared/errors";

/**
 * 断一次调用抛出的 `AppError`：错误键与 HTTP 状态同时对上。
 *
 * 同一形状曾散在 4 个 `pi-*.test.ts` 里各写一遍（T05 起就带过来的），收在这里
 * 一处维护。调用方把「应当是错的」那次调用包成闭包传进来。
 */
export async function expectPiError(
  run: () => Promise<unknown>,
  key: string,
  status: number,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).i18nKey).toBe(key);
    expect((error as AppError).status).toBe(status);
    return;
  }
  throw new Error(`预期抛出 ${key}，实际没有抛错`);
}
