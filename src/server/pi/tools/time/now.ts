import {defineTool} from "@earendil-works/pi-durable";
import {obj} from "@earendil-works/pi-schema";
import {DAY_KEY_LENGTH} from "@/shared/DateTime";
import {PI_TIMEZONE, tzOffsetMinutes} from "@/shared/PiSchedule";
import {text} from "../shared";
import {toIso} from "../../store";

const MINUTE_MS = 60_000;

/**
 * timeNow 无参工具（原 timeTools 内的 timeNow）。
 *
 * 无参工具不需要 db / owner，故**不接 context**——与 context 系工具分开装，是全方案唯一的签名例外。
 */
export function timeNowTool() {
  return defineTool({
    name: "timeNow",
    description: "获取当前时间。返回 " + PI_TIMEZONE + " 本地时间、UTC 时间与今天日期。",
    parameters: obj({}),
    replay: "safe",
    execute: async () => {
      const offsetMinutes = tzOffsetMinutes(PI_TIMEZONE) ?? 0;
      const now = new Date();
      const utc = toIso(now);
      // workerd 只给 UTC；UTC 毫秒加上时区偏移再用 UTC 字段格式化，即得当地墙上时间。
      const local = toIso(new Date(now.getTime() + offsetMinutes * MINUTE_MS));
      const sign = offsetMinutes < 0 ? "-" : "+";
      const offsetHours = offsetMinutes / 60;
      return {
        output: text(JSON.stringify({
          utc,
          local,
          timezone: PI_TIMEZONE,
          utcOffset: `${sign}${offsetHours}`,
          todayLocal: local.slice(0, DAY_KEY_LENGTH),
        })),
        details: {utc, local, timezone: PI_TIMEZONE},
      };
    },
  });
}

// 三属性全关：纯内部计算，不读 key / base_url / headers_cipher（ADR-0106）。
/** ENDPOINT = ""; —— 不连外部端点（url: false），无默认地址。 */
timeNowTool.config = {key: false, url: false, headers: false} as const;
