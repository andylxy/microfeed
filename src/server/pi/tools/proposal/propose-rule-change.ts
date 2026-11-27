import {defineTool} from "@earendil-works/pi-durable";
import {bool, obj, opt, str} from "@earendil-works/pi-schema";
import {PI_RULE_KINDS, type PiRuleKind, type PiRuleProposal} from "@/shared/Pi";
import {PI_TIMEZONE} from "@/shared/PiSchedule";
import {randomShortUUID} from "@/shared/StringUtils";
import {AppError} from "@/shared/errors";
import type {PiToolContext} from "../shared";
import {text} from "../shared";
import {fieldsFromRuleRow, proposeRuleChange as proposeRuleChangeAction} from "../../pending-actions";
import {PI_ERRORS} from "../../errors";

/** 提议新增/修改/删除一条提醒规则（原 ruleProposalTool，改名为与工具 name 同名；不直接写库，走 HITL）。 */
export function proposeRuleChangeTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "proposeRuleChange",
    description:
      "提议新增/修改/删除一条提醒规则。不会立即写库：生成一条待确认动作，由人在后台「规则待确认」里确认后生效（TTL 14 天）。",
    parameters: obj({
      op: str({description: "create / update / delete", minLength: 6, maxLength: 6}),
      targetId: opt(str({description: "update / delete 时的 pi_rule.id", maxLength: 11})),
      name: opt(str({description: "规则名（create/update 必填）", maxLength: 200})),
      kind: opt(str({description: "reminder / digest / agent_prompt", maxLength: 16})),
      message: opt(str({description: "提醒文案", maxLength: 2000})),
      scheduleSpec: opt(str({
        description: "排期，如 every:60 / daily:09:00 / weekly:1:09:00 / monthly:1:09:00 / once:2026-12-01T09:00",
        maxLength: 200,
      })),
      timezone: opt(str({description: "时区，只支持 UTC 与 Asia/Shanghai", maxLength: 64})),
      enabled: opt(bool({description: "是否启用，默认 true"})),
      preview: opt(str({description: "给确认人看的一句话变更说明", maxLength: 2000})),
    }),
    execute: async (args) => {
      const op = args.op;
      if (op !== "create" && op !== "update" && op !== "delete") {
        throw new AppError(PI_ERRORS.invalidInput, 400);
      }
      const current = op === "create" || !args.targetId
        ? null
        : await db.prepare(
          "SELECT name, kind, message, schedule_spec, timezone, enabled, next_run_at, updated_at FROM pi_rule " +
            "WHERE owner_user_id = ? AND id = ?",
        ).bind(ownerUserId, args.targetId).first();
      if (op !== "create" && !current) throw new AppError(PI_ERRORS.notFound, 404);

      if (args.kind !== undefined && !PI_RULE_KINDS.includes(args.kind as PiRuleKind)) {
        throw new AppError(PI_ERRORS.invalidInput, 400);
      }
      const kind = (args.kind as PiRuleKind | undefined) ?? "reminder";
      const proposal: PiRuleProposal = {
        op,
        fields: op === "delete"
          ? null
          : {
            name: args.name ?? "",
            kind,
            message: args.message ?? "",
            scheduleSpec: args.scheduleSpec ?? "",
            timezone: args.timezone ?? PI_TIMEZONE,
            enabled: args.enabled !== false,
          },
        expected: current ? fieldsFromRuleRow(current) : null,
      };
      const id = randomShortUUID();
      const action = await proposeRuleChangeAction(db, ownerUserId, id, {
        tool: "proposeRuleChange",
        targetId: args.targetId ?? null,
        proposal,
        preview: args.preview ?? "",
      });
      return {
        output: text(`已生成待确认动作（id=${action.id}），确认后生效，14 天内有效。`),
        details: {id: action.id, op},
      };
    },
  });
}

// 三属性全关：写内部 D1 表（待确认动作），不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
proposeRuleChangeTool.config = {key: false, url: false, headers: false} as const;
