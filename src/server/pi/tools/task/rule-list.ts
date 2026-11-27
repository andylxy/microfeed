import {defineTool} from "@earendil-works/pi-durable";
import {bool, obj, opt} from "@earendil-works/pi-schema";
import type {PiToolContext} from "../shared";
import {all, LIST_LIMIT, text} from "../shared";

/** 列出自己的提醒规则（原独立 builder ruleListTool，ADR-0089）。 */
export function ruleListTool(context: PiToolContext) {
  const {db, ownerUserId} = context;
  return defineTool({
    name: "ruleList",
    description: "列出自己的提醒规则（默认只列启用的，含排期与上次触发时间）。",
    parameters: obj({
      enabledOnly: opt(bool({description: "是否只列启用的，默认 true"})),
    }),
    replay: "safe",
    execute: async (args) => {
      const enabledOnly = args.enabledOnly !== false;
      // d1scan:ignore 走 pi_rule_owner (owner_user_id, enabled, next_run_at)。
      const rows = enabledOnly
        ? await all(db,
          "SELECT id, name, kind, schedule_spec, timezone, next_run_at, run_count FROM pi_rule " +
            "WHERE owner_user_id = ? AND enabled = 1 " +
            "ORDER BY next_run_at LIMIT ?",
          [ownerUserId, LIST_LIMIT])
        : await all(db,
          // d1scan:ignore 走 pi_rule_owner (owner_user_id, enabled, next_run_at) 左前缀，LIMIT 收口。
          "SELECT id, name, kind, schedule_spec, timezone, enabled, next_run_at, run_count FROM pi_rule " +
            "WHERE owner_user_id = ? ORDER BY updated_at DESC LIMIT ?",
          [ownerUserId, LIST_LIMIT]);
      return {output: text(JSON.stringify(rows)), details: {count: rows.length}};
    },
  });
}

// 三属性全关：只查内部 D1 表，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
ruleListTool.config = {key: false, url: false, headers: false} as const;
