/**
 * ADR-0105：key 一次解密注入 resolvedKeys 的行为测试（只写不跑）。
 *
 * 用 resolveToolConfigs 作为装配 seam——它返回 {unusable, resolvedKeys}，
 * 测的是「声明 key 的工具解密一次后的明文集合」，不涉及工具 execute 内部。
 *
 * 当前 0/22 工具声明 key，门控用例在测试内临时改派生表声明，夹具的 afterEach 复位。
 *
 * 9 个单测覆盖行为；plan 里的另 2 个（004 红/绿、漏挂 config FAIL）属门禁静态检查，
 * 由 pi:config-check 的红→绿实证承担，不在 vitest 里重复——分工见 ADR-0105 D3。
 */

import {describe, expect, it} from "vitest";

import {
  PI_TOOL_CONFIG_REQUIREMENTS,
  PI_TOOL_NAMES,
  resolveToolConfigs,
} from "@/server/pi/tools/registry";
import {emptyPiDatabase} from "./support/pi-sqlite-db";
import {restoreToolConfigAfterEach, testProviderKeyEnv} from "./support/pi-tool-config-fixture";
import {encryptProviderKey} from "@/server/pi/key-crypto";
import {setToolEnabled, setToolKey} from "@/server/pi/tool-registry-store";

restoreToolConfigAfterEach();

describe("ADR-0105 派生表与 resolvedKeys 注入", () => {
  it("1. 派生表 22/22 且与工具名顺序一致", () => {
    expect(Object.keys(PI_TOOL_CONFIG_REQUIREMENTS)).toHaveLength(PI_TOOL_NAMES.length);
    expect(Object.keys(PI_TOOL_CONFIG_REQUIREMENTS).join()).toBe(PI_TOOL_NAMES.join());
  });

  it("2. 声明 key + 好密文 → resolvedKeys 1 键，值等于明文", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    const enc = await encryptProviderKey(testProviderKeyEnv(), "sk-good");
    await setToolKey(db, "weatherCurrent", enc);
    const {unusable, resolvedKeys} = await resolveToolConfigs(db, testProviderKeyEnv());
    expect(unusable.has("weatherCurrent")).toBe(false);
    expect(Object.keys(resolvedKeys)).toEqual(["weatherCurrent"]);
    expect(resolvedKeys["weatherCurrent"]).toBe("sk-good");
  });

  it("3. 声明 key + 无密文 → resolvedKeys 0 键，工具进 unusable", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    const {unusable, resolvedKeys} = await resolveToolConfigs(db, testProviderKeyEnv());
    expect(unusable.has("weatherCurrent")).toBe(true);
    expect(Object.keys(resolvedKeys)).toHaveLength(0);
  });

  it("4. 声明 key + 坏密文（错 KEK）→ 0 键，工具进 unusable", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    await setToolKey(db, "weatherCurrent", {
      cipher: (await encryptProviderKey({UPLOAD_SIGNING_KEY: "wrong"}, "sk-x")).cipher,
      hint: "…xxxx",
    });
    const {unusable, resolvedKeys} = await resolveToolConfigs(db, testProviderKeyEnv());
    expect(unusable.has("weatherCurrent")).toBe(true);
    expect(Object.keys(resolvedKeys)).toHaveLength(0);
  });

  it("5. 禁用位不影响门控取值（D 的剔除在 installPiTools，由恒等式断言兜）", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    await setToolKey(db, "weatherCurrent", await encryptProviderKey(testProviderKeyEnv(), "sk-a"));
    await setToolEnabled(db, "weatherCurrent", false);
    const {resolvedKeys} = await resolveToolConfigs(db, testProviderKeyEnv());
    // 门控层不读禁用位：禁用是装配层的事，本 seam 只看密文好坏。
    expect(resolvedKeys["weatherCurrent"]).toBe("sk-a");
  });

  it("9. key 好但 headers required 缺 → 明文不留（幽灵键回归）", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: "required"};
    const db = emptyPiDatabase();
    await setToolKey(db, "weatherCurrent", await encryptProviderKey(testProviderKeyEnv(), "sk-good"));
    const {unusable, resolvedKeys} = await resolveToolConfigs(db, testProviderKeyEnv());
    // headers 把工具判成不可用，明文一旦留下就是「注册 21 个工具却有 1 个键」的幽灵键。
    expect(unusable.has("weatherCurrent")).toBe(true);
    expect(Object.keys(resolvedKeys)).toHaveLength(0);
  });

  it("6. key 轮换 A→B：新装配读到 B", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    await setToolKey(db, "weatherCurrent", await encryptProviderKey(testProviderKeyEnv(), "sk-a"));
    const first = await resolveToolConfigs(db, testProviderKeyEnv());
    await setToolKey(db, "weatherCurrent", await encryptProviderKey(testProviderKeyEnv(), "sk-b"));
    const second = await resolveToolConfigs(db, testProviderKeyEnv());
    expect(first.resolvedKeys["weatherCurrent"]).toBe("sk-a");
    expect(second.resolvedKeys["weatherCurrent"]).toBe("sk-b");
  });

  it("7. 未声明 key 的工具写 key → 派生表 key=false 且 0 键", async () => {
    const db = emptyPiDatabase();
    await setToolKey(db, "timeNow", await encryptProviderKey(testProviderKeyEnv(), "sk-unused"));
    expect(PI_TOOL_CONFIG_REQUIREMENTS["timeNow"].key).toBe(false);
    const {resolvedKeys} = await resolveToolConfigs(db, testProviderKeyEnv());
    expect(Object.keys(resolvedKeys)).toHaveLength(0);
  });

  it("8. 2 个 key 工具 1 好 1 坏 → 1 键（恒等式 K−B−D）", async () => {
    PI_TOOL_CONFIG_REQUIREMENTS["weatherCurrent"] = {key: true, url: false, headers: false};
    PI_TOOL_CONFIG_REQUIREMENTS["factSearch"] = {key: true, url: false, headers: false};
    const db = emptyPiDatabase();
    await setToolKey(db, "weatherCurrent", await encryptProviderKey(testProviderKeyEnv(), "sk-good"));
    // factSearch 无密文 → B=1
    const {unusable, resolvedKeys} = await resolveToolConfigs(db, testProviderKeyEnv());
    expect(unusable.has("factSearch")).toBe(true);
    expect(Object.keys(resolvedKeys)).toEqual(["weatherCurrent"]);
  });
});
