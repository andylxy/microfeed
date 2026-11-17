/**
 * Pi 模块模型 id 解析：两份 wrangler 配置的 vars.PI_MODEL_ID 是唯一真源
 * （逐字节相同），代码只读 env.PI_MODEL_ID，空值就地抛错（fast-fail）。
 */

import {AppError} from "@/shared/errors";

import {PI_ERRORS} from "./errors";

/** 空值即配置缺失，就地抛 500（不做 fallback，不写默认值）。 */
export function resolvePiModelId(env: {PI_MODEL_ID?: string}): string {
  const id = env.PI_MODEL_ID;
  if (!id) throw new AppError(PI_ERRORS.aiNotConfigured, 500);
  return id;
}
