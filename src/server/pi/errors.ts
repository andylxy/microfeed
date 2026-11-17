/**
 * Pi 模块的错误键（19 键，与 `errors.pi.*` 的 i18n 键一一对应）。
 *
 * 单独成模块是为了让 `action-log.ts` / `pending-actions.ts` 能抛 AppError
 * 而不 import `handlers.ts`（否则 handlers → store → action-log → handlers 成环）。
 */

export const PI_ERRORS = {
  invalidInput: "errors.pi.invalidInput",
  notFound: "errors.pi.notFound",
  purgeNeedsDelete: "errors.pi.purgeNeedsDelete",
  aiNotConfigured: "errors.pi.aiNotConfigured",
  agentBusy: "errors.pi.agentBusy",
  operationNotFound: "errors.pi.operationNotFound",
  modelInvalid: "errors.pi.modelInvalid",
  quotaExceeded: "errors.pi.quotaExceeded",
  transcriptMissing: "errors.pi.transcriptMissing",
  turnLimit: "errors.pi.turnLimit",
  doNameConflict: "errors.pi.doNameConflict",
  actionRollbackFailed: "errors.pi.actionRollbackFailed",
  pendingActionExpired: "errors.pi.pendingActionExpired",
  reviewResolved: "errors.pi.reviewResolved",
  pendingActionVersion: "errors.pi.pendingActionVersion",
  ruleConflict: "errors.pi.ruleConflict",
  usageMissing: "errors.pi.usageMissing",
  providerConfigInvalid: "errors.pi.providerConfigInvalid",
  allProvidersFailed: "errors.pi.allProvidersFailed",
} as const;
