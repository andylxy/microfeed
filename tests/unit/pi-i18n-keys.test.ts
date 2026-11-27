/**
 * `errors.pi.*` 的 17 个键在双语里都能 resolve（方案 §12 / §10 收集盲区）。
 *
 * 为什么要单独一个文件：`scripts/check-i18n.ts:59-66` 的 `PATTERNS` 只认
 * `new AppError(<字符串字面量>)`，而本模块的范式是 `new AppError(PI_ERRORS.xxx, 400)`
 * ——首参是标识符。结果这 17 个键在门禁里**收集 0 处**，键写错了 `yarn i18n:check`
 * 也不会红，线上只会显示原始 key。这里显式枚举 `Object.values(PI_ERRORS)` 兜住。
 */

import {describe, expect, it} from "vitest";

import {PI_ERRORS} from "@/server/pi/errors";
import {translationResources} from "@/shared/i18n";

type NestedRecord = Record<string, unknown>;

/** 按 `.` 拆路径取值；任一段缺失返回 undefined。 */
function resolve(source: NestedRecord, path: string): unknown {
  let cursor: unknown = source;
  for (const segment of path.split(".")) {
    if (typeof cursor !== "object" || cursor === null) return undefined;
    cursor = (cursor as NestedRecord)[segment];
  }
  return cursor;
}

const en = translationResources.en.translation as unknown as NestedRecord;
const zh = translationResources["zh-CN"].translation as unknown as NestedRecord;

describe("errors.pi 键", () => {
  it("PI_ERRORS 恰好 17 键（新增错误键要同步改这里与两份 i18n）", () => {
    expect(Object.keys(PI_ERRORS)).toHaveLength(17);
  });

  it("每个键都以 errors.pi. 开头且无重复值", () => {
    const values = Object.values(PI_ERRORS);
    for (const key of values) {
      expect(key.startsWith("errors.pi.")).toBe(true);
    }
    expect(new Set(values).size).toBe(values.length);
  });

  it("17 键在 en 里都能取到非空字符串", () => {
    for (const key of Object.values(PI_ERRORS)) {
      const value = resolve(en, key);
      expect(typeof value, `en 缺 ${key}`).toBe("string");
      expect((value as string).length, `en 的 ${key} 是空串`).toBeGreaterThan(0);
    }
  });

  it("17 键在 zh-CN 里都能取到非空字符串", () => {
    for (const key of Object.values(PI_ERRORS)) {
      const value = resolve(zh, key);
      expect(typeof value, `zh-CN 缺 ${key}`).toBe("string");
      expect((value as string).length, `zh-CN 的 ${key} 是空串`).toBeGreaterThan(0);
    }
  });

  it("zh-CN 文案与 en 不同（防止复制粘贴时忘翻译）", () => {
    const same = Object.values(PI_ERRORS).filter(
      (key) => resolve(en, key) === resolve(zh, key),
    );
    expect(same).toEqual([]);
  });

  it("allProvidersFailed 带 reason 占位（聚合每家的失败信息）", () => {
    for (const source of [en, zh]) {
      expect(String(resolve(source, PI_ERRORS.allProvidersFailed))).toContain("{{reason}}");
    }
  });
});

describe("Pi 页面的菜单与标题键", () => {
  it("menu.item.pi 双语存在（group_pi 分组节点的 i18n_key 指向它，ADR-0078 保留）", () => {
    expect(typeof resolve(en, "menu.item.pi")).toBe("string");
    expect(typeof resolve(zh, "menu.item.pi")).toBe("string");
  });

  // ADR-0078 拆分后：9 个子页各有一套 pageTitle / pageDocumentTitle（驼峰键，
  // 与其余模块同一套约定）。旧 pageTitle.pi / pageDocumentTitle.pi 随单页退役。
  const piPageKeys = [
    "pageTitle.piChat", "pageDocumentTitle.piChat",
    "pageTitle.piMemory", "pageDocumentTitle.piMemory",
    "pageTitle.piNotes", "pageDocumentTitle.piNotes",
    "pageTitle.piTasks", "pageDocumentTitle.piTasks",
    "pageTitle.piRules", "pageDocumentTitle.piRules",
    "pageTitle.piAudit", "pageDocumentTitle.piAudit",
    "pageTitle.piPending", "pageDocumentTitle.piPending",
    "pageTitle.piProviders", "pageDocumentTitle.piProviders",
    "pageTitle.piUsage", "pageDocumentTitle.piUsage",
  ];
  it("9 个子页的 pageTitle / pageDocumentTitle 双语存在", () => {
    for (const key of piPageKeys) {
      expect(typeof resolve(en, key), `en 缺 ${key}`).toBe("string");
      expect(typeof resolve(zh, key), `zh-CN 缺 ${key}`).toBe("string");
    }
  });

  it("pi.* 九个二级块在双语里键集一致", () => {
    const enPi = (en.pi ?? {}) as NestedRecord;
    const zhPi = (zh.pi ?? {}) as NestedRecord;
    expect(Object.keys(zhPi).sort()).toEqual(Object.keys(enPi).sort());
  });
});
