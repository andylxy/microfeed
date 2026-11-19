import {createAI} from "agents/models/pi-ai";
import {AppError} from "@/shared/errors";
import {PI_ERRORS} from "./errors";

/** Workers AI 的物理通道：生产走 binding（Cloudflare 内网专用），本地走 REST（公网 + Bearer）。 */
export type PiAITransport = "binding" | "rest";

export interface PiAIHandle {
  ai: ReturnType<typeof createAI>;
  transport: PiAITransport;
}

/**
 * 按 env 选 Workers AI 的物理通道，两处装配点共用（ADR-0081 D7）。
 *
 * - token 与 accountId 双非空 → REST（`httpTransport`）；
 * - token 空（不论 accountId 有无）→ binding（`bindingTransport`，生产默认）；
 * - token 有、accountId 空 → 抛错（配置矛盾，SDK 的 `createTransport` 也不会回落 binding）。
 *
 * 只传一种 settings：SDK 先判 `binding`（`images-CfuRCjwq.js` L735），
 * 同时传 binding 与 `{accountId, apiToken}` 会让 REST 永不生效。
 */
export function createPiAI(env: Env): PiAIHandle {
  const token = env.PI_CLOUDFLARE_API_TOKEN?.trim() ?? "";
  const accountId = env.MICROFEED_CLOUDFLARE_ACCOUNT_ID?.trim() ?? "";
  if (token && accountId) {
    return {ai: createAI({accountId, apiToken: token}), transport: "rest"};
  }
  if (token) {
    throw new AppError(PI_ERRORS.aiNotConfigured, 500, {
      reason: "PI_CLOUDFLARE_API_TOKEN is set but MICROFEED_CLOUDFLARE_ACCOUNT_ID is missing",
    });
  }
  return {ai: createAI({binding: env.AI}), transport: "binding"};
}
