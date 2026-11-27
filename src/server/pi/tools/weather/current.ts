import {defineTool} from "@earendil-works/pi-durable";
import {obj, opt, num} from "@earendil-works/pi-schema";
import {AppError} from "@/shared/errors";
import type {PiToolContext} from "../shared";
import {text} from "../shared";
import {PI_ERRORS} from "../../errors";
import {readToolBaseUrl, readToolRequestHeaders} from "../../tool-registry-store";

/**
 * weatherCurrent 工具（天气域首个工具，走 docs/pi/add-tool-onboarding.md 流程接入）。
 *
 * 数据源 Open-Meteo（`api.open-meteo.com`）：**免密钥**、免费、无需注册。只读工具，
 * 标 `replay: "safe"`；不写库、不产生审计。
 *
 * ADR-0103：请求端点与自定义头都外置——execute 读 `pi_tool_registry.base_url` 与
 * `headers_cipher`（管理员在 tools 页填）。url 读不到回落代码默认 `ENDPOINT`
 * （url 宽门控：不填不报错、照常跑）；header 未配置解得空对象、照常请求。非空但非 https
 * 的 base_url 已在装配门控被拦（SSRF 红线），此处只处理空。
 *
 * 外部 fetch 带 `AbortSignal.timeout`（对照 `cloud-usage/CloudflareClient.ts:151` 惯例），
 * 超时/非 2xx/返回形状不符一律抛 `PI_ERRORS.upstreamFailed`（502），不返回 error-shaped
 * （fast-fail）；输入参数错误才用 `invalidInput`（400）。
 */

/** 要连的 url（默认值，db 未配置时用它）。 */
const ENDPOINT = "https://api.open-meteo.com/v1/forecast";
const REQUEST_TIMEOUT_MS = 8000;
/** 本工具名：装配门控、库读写、配置清单三处都靠这个名字对齐，只在此处写一次。 */
const TOOL_NAME = "weatherCurrent";

/** WMO 天气码 → 中文描述（Open-Meteo 返回 0-99 的整数码）。只列常见码，其余回落「天气码 N」。 */
const WMO_CODE_ZH: Readonly<Record<number, string>> = {
  0: "晴",
  1: "大致晴朗",
  2: "局部多云",
  3: "阴",
  45: "雾",
  48: "雾凇",
  51: "小毛毛雨",
  53: "毛毛雨",
  55: "大毛毛雨",
  61: "小雨",
  63: "中雨",
  65: "大雨",
  71: "小雪",
  73: "中雪",
  75: "大雪",
  80: "阵雨",
  81: "中阵雨",
  82: "强阵雨",
  95: "雷阵雨",
  96: "雷阵雨伴冰雹",
};

/** Open-Meteo `current_weather` 返回形状（只取我们要暴露给模型的字段）。 */
interface OpenMeteoCurrent {
  temperature?: number;
  windspeed?: number;
  winddirection?: number;
  weathercode?: number;
  is_day?: number;
}

export function weatherCurrentTool({db, env}: PiToolContext) {
  // ADR-0103：现在触库了（读外置 base_url 与自定义 header）；builder 定义期不触库，
  // 首查在 execute() 里。
  return defineTool({
    name: TOOL_NAME,
    description: "获取某地当前天气（温度、风速、天气状况）。需给纬度 latitude 与经度 longitude。数据来源 Open-Meteo",
    parameters: obj({
      latitude: opt(num({description: "纬度，-90 到 90，北纬为正"})),
      longitude: opt(num({description: "经度，-180 到 180，东经为正"})),
    }),
    replay: "safe",
    execute: async (args) => {
      const latitude = args.latitude ?? 39.9042; // 缺省北京；模型应尽量从用户话语取坐标
      const longitude = args.longitude ?? 116.4074;
      if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
        throw new AppError(PI_ERRORS.invalidInput, 400);
      }
      // ADR-0103：外置 url 回落默认（空 = 未配置，照常跑）；非 https 已被装配门控拦。
      const stored = await readToolBaseUrl(db, TOOL_NAME);
      const endpoint = stored === null || stored === "" ? ENDPOINT : stored;
      // 用 URL 拼参：base_url 自带 query（自建网关常见 `?apikey=…`）时，字符串拼接会拼出
      // 第二个 `?`，整条 query 被吃进参数值里。
      const url = new URL(endpoint);
      url.searchParams.set("latitude", String(latitude));
      url.searchParams.set("longitude", String(longitude));
      url.searchParams.set("current_weather", "true");
      url.searchParams.set("timezone", "auto");
      // ADR-0103：管理员配置的自定义头（值密文存库，此处解密）；未配置是 {}，
      // `optional` 声明下照常请求。
      const headers = await readToolRequestHeaders(db, env, TOOL_NAME);
      let response: Response;
      try {
        response = await fetch(url, {
          headers,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        throw new AppError(PI_ERRORS.upstreamFailed, 502);
      }
      if (!response.ok) {
        throw new AppError(PI_ERRORS.upstreamFailed, 502);
      }
      const payload = (await response.json()) as {current_weather?: OpenMeteoCurrent};
      const current = payload.current_weather;
      if (!current || typeof current.temperature !== "number") {
        throw new AppError(PI_ERRORS.upstreamFailed, 502);
      }
      const code = current.weathercode ?? -1;
      const summary = {
        latitude,
        longitude,
        temperatureC: current.temperature,
        windSpeedKmh: current.windspeed ?? null,
        windDirectionDeg: current.winddirection ?? null,
        weatherCode: code,
        weatherText: WMO_CODE_ZH[code] ?? `天气码 ${code}`,
        isDay: current.is_day === 1,
      };
      return {output: text(JSON.stringify(summary)), details: summary};
    },
  });
}

// 三属性全显式（ADR-0106）：免密钥源故 key 关闭（不读 api_key_cipher）、端点可外置、
// 允许自定义头且填不填都能跑。
weatherCurrentTool.config = {key: false, url: true, headers: "optional"} as const;
