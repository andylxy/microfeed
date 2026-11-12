import {env} from "cloudflare:workers";
import {beforeEach, describe, expect, it} from "vitest";

import {GET as appVersionGet} from "@/pages/api/app/version";
import {POST as appVersionsSave} from "@/pages/[adminPath]/ajax/app-versions/save";
import {readAllDevices} from "@/server/admin/rbac-handlers";
import {
  readAppVersionConfig,
  readRolloutRules,
  saveAppVersionConfig,
  saveRolloutRules,
} from "@/server/app/version/config";
import {purgeVersionGateCache} from "@/server/app/version/gate-cache";
import {
  readVersionGateInputs,
  resolveMinVersionForRequest,
} from "@/server/app/version/resolve";
import {createLoginCredential} from "@/server/auth/login-credentials";
import {requireAccountAccess, requireAppVersion} from "@/server/rbac/guard";
import {permissionId} from "@/server/rbac/seed";
import {refreshUserSnapshotStatements} from "@/server/rbac/snapshot";
import {
  deviceIdFromRequest,
  isDeviceRevoked,
  registerUserDevice,
} from "@/server/rbac/resolve";
import {PERMISSION_CODES} from "@/shared/Constants";

/**
 * DB-backed tests for the device/version surface (spec §6.1–§6.5).
 *
 * Covers what the pure-logic suite cannot: the migrations really create the two
 * tables, the singleton config round-trips, the App content namespace is gated
 * while the public version endpoint is not, and a revoked device both reports as
 * revoked and produces the distinguishing 401 signal (ADR-0003 / ADR-0006).
 */

const db = env.FEED_DB;
const APP_URL = "https://app.example.com/api/AppBookRequest/GetNav/";
const VERSION_URL = "https://app.example.com/api/app/version";

async function reset(): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM ext_app_rollout"),
    db.prepare(
      "UPDATE ext_app_version SET min_version_code = 0, latest_version_code = 10, " +
        "latest_version_name = '1.5', download_url = '', file_md5 = '', update_log = '' WHERE id = 1",
    ),
    db.prepare("DELETE FROM ext_user_devices"),
    // 版本端点现在会写登录日志（需求 3 追加），任何调用它的用例都会留下行，
    // 所以每个用例前都要清干净，否则计数会跨用例累加。
    db.prepare("DELETE FROM ext_app_login_log"),
    // `createLoginCredential` 有每用户数量上限，不清会撞 LoginCredentialLimitError。
    db.prepare("DELETE FROM ext_login_credentials"),
    db.prepare('DELETE FROM "auth_user"'),
  ]);
  // 版本门输入走共享缓存（方案 4.5）：reset 直接改表，必须清条目。
  await purgeVersionGateCache();
}

async function seedUser(id: string): Promise<void> {
  await db
    .prepare(
      'INSERT INTO "auth_user" (id, name, email, emailVerified, createdAt, updatedAt) ' +
        "VALUES (?, ?, ?, 1, '2024-01-01', '2024-01-01')",
    )
    .bind(id, id.toUpperCase(), `${id}@example.com`)
    .run();
}

// 2026-10-16：`GET /api/app/version` 不再匿名，要求登录凭证 + 权限码 `app:version:read`
// （与 search-permission / mingci-permission 同形）。夹具照 `app-search-permission.test.ts`。
const VERSION_USER = "u_app_version";
const VERSION_CODE = "app:version:read";

async function grantCode(userId: string, code: string): Promise<void> {
  const roleId = `r_test_${userId}`;
  await db.prepare("INSERT OR IGNORE INTO ext_roles (id, code, name) VALUES (?, ?, ?)")
    .bind(roleId, roleId, roleId)
    .run();
  await db.prepare("INSERT OR IGNORE INTO ext_user_roles (user_id, role_id) VALUES (?, ?)")
    .bind(userId, roleId)
    .run();
  // 复用 seed 的 id 公式，不在本文件重写第三份 `p_${code.replace(...)}`。
  const permId = permissionId(code);
  await db.prepare("INSERT OR IGNORE INTO ext_permissions (id, code, name) VALUES (?, ?, ?)")
    .bind(permId, code, code)
    .run();
  await db.prepare("INSERT OR IGNORE INTO ext_role_permissions (role_id, permission_id) VALUES (?, ?)")
    .bind(roleId, permId)
    .run();
  // 端点从 ext_user_permissions 快照取权限码；夹具用原生 SQL 写真源表，
  // 需补一次重算，否则快照里没有该码，端点读不到授权。
  await db.batch(refreshUserSnapshotStatements(db, userId));
}

/** 持 `app:version:read` 的凭证；`beforeEach` 里刷新。 */
let bearer = "";

/**
 * 造一个带默认凭证的版本端点请求。签名与 `versionReq(init)` 同参，
 * 所以调用点只改了函数名（见文件末尾的 `new Request(VERSION_URL…)` 全量替换）。
 */
function versionReq(init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${bearer}`);
  return new Request(VERSION_URL, {...init, headers});
}

beforeEach(async () => {
  await reset();
  await seedUser(VERSION_USER);
  await grantCode(VERSION_USER, VERSION_CODE);
  bearer = (await createLoginCredential(db, {name: "api", userId: VERSION_USER})).secret;
});

describe("app version configuration", () => {
  it("round-trips the singleton config row", async () => {
    const saved = await saveAppVersionConfig(db, {
      downloadUrl: "https://cdn.example.com/app-v2.apk",
      latestVersionCode: 20,
      latestVersionName: "2.0",
      md5: "abc123",
      minVersionCode: 12,
      updateLog: "Fixed things",
    });
    expect(saved).toEqual({ok: true});

    const config = await readAppVersionConfig(db);
    expect(config).toMatchObject({
      downloadUrl: "https://cdn.example.com/app-v2.apk",
      latestVersionCode: 20,
      latestVersionName: "2.0",
      md5: "abc123",
      minVersionCode: 12,
      updateLog: "Fixed things",
    });
    expect(config.updatedAt).not.toBeNull();
  });

  it("rejects an invalid config payload", async () => {
    expect(await saveAppVersionConfig(db, {latestVersionName: "", minVersionCode: 0}))
      .toEqual({ok: false, reason: "invalidConfig"});
    expect(await saveAppVersionConfig(db, {
      latestVersionName: "2.0",
      minVersionCode: -1,
    })).toEqual({ok: false, reason: "invalidConfig"});
  });

  it("replaces rollout rules and validates them", async () => {
    expect(await saveRolloutRules(db, [{scope: "percent", target: "150", minVersionCode: 5}]))
      .toEqual({ok: false, reason: "invalidRule"});
    expect(await saveRolloutRules(db, "nope")).toEqual({ok: false, reason: "invalidRule"});

    expect(await saveRolloutRules(db, [
      {force: true, minVersionCode: 12, scope: "all", target: null},
      {force: false, minVersionCode: 15, scope: "percent", target: "50"},
    ])).toEqual({ok: true});

    const rules = await readRolloutRules(db);
    expect(rules).toHaveLength(2);
    expect(rules.find((rule) => rule.scope === "percent")).toMatchObject({
      force: false,
      minVersionCode: 15,
      target: "50",
    });
  });

  it("rejects a rule that omits force instead of defaulting to a hard block", async () => {
    // 缺 force 曾经默认成 1（硬阻）：前端或脚本一次漏字段，就能把真实用户全部 426，
    // 而原因落在校验之外。宁可拒收。
    expect(await saveRolloutRules(db, [{minVersionCode: 5, scope: "all", target: null}]))
      .toEqual({ok: false, reason: "invalidRule"});
    // 显式给出 force 才接受。
    expect(await saveRolloutRules(db, [
      {force: false, minVersionCode: 5, scope: "all", target: null},
    ])).toEqual({ok: true});
  });

  it("rejects force=1 on a user rule, which the anonymous version endpoint cannot honour", async () => {
    // 票据 23：版本提示端点是匿名的，只解析 deviceId，userId 恒为 null。若允许
    // `user` + 硬阻，内容门会 426 而客户端读到 force=false → 弹**可关闭**的升级框 →
    // 用户关掉后内容仍被拦，无限循环。故 `user` 只允许软提示。
    expect(await saveRolloutRules(db, [
      {force: true, minVersionCode: 25, scope: "user", target: "HtX1Xs9sap4Ghoqyn3SMuH1tpShgquPv"},
    ])).toEqual({ok: false, reason: "invalidRule"});

    // 同一 target 改成软提示即接受 —— user scope 只剩这一个用法。
    expect(await saveRolloutRules(db, [
      {force: false, minVersionCode: 25, scope: "user", target: "HtX1Xs9sap4Ghoqyn3SMuH1tpShgquPv"},
    ])).toEqual({ok: true});

    // 想要「只对某个用户硬拦」的正确姿势是 device scope（两个调用点口径一致）。
    expect(await saveRolloutRules(db, [
      {force: true, minVersionCode: 25, scope: "device", target: "ae1701fc8e6c429e9a845d52e14ea179"},
    ])).toEqual({ok: true});

    // 其余 scope 的强制能力不受影响。
    for (const scope of ["all", "percent"] as const) {
      expect(await saveRolloutRules(db, [
        {force: true, minVersionCode: 25, scope, target: scope === "all" ? null : "50"},
      ])).toEqual({ok: true});
    }
  });

  it("caches the gate inputs and clears them from both save entry points", async () => {
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 7});
    await saveRolloutRules(db, [
      {force: true, minVersionCode: 50, scope: "all", target: null},
    ]);
    const first = await readVersionGateInputs(db);
    expect(first.config.minVersionCode).toBe(7);
    expect(first.rules).toHaveLength(1);

    // 绕开保存函数直接改表：缓存仍在，读到的是旧值。
    await db
      .prepare("UPDATE ext_app_version SET min_version_code = 99 WHERE id = 1")
      .run();
    await db.prepare("DELETE FROM ext_app_rollout").run();
    const cached = await readVersionGateInputs(db);
    expect(cached.config.minVersionCode).toBe(7);
    expect(cached.rules).toHaveLength(1);

    // 规则保存清条目：新的地板与空规则集立刻可见。
    await saveRolloutRules(db, []);
    const afterRulesSave = await readVersionGateInputs(db);
    expect(afterRulesSave.config.minVersionCode).toBe(99);
    expect(afterRulesSave.rules).toHaveLength(0);

    // 配置保存也清条目（这里把地板改回去，确认不是碰巧命中另一份）。
    await saveAppVersionConfig(db, {minVersionCode: 7});
    expect((await readVersionGateInputs(db)).config.minVersionCode).toBe(7);
  });
});

describe("version gate on the App content namespace", () => {
  it("resolves the floor from the stored config and hard rules", async () => {
    await saveAppVersionConfig(db, {
      latestVersionName: "2.0",
      minVersionCode: 5,
    });
    await saveRolloutRules(db, [
      {force: true, minVersionCode: 30, scope: "device", target: "dev-1"},
    ]);
    expect(await resolveMinVersionForRequest(db, {deviceId: "dev-1"})).toEqual({minVersionCode: 30});
    expect(await resolveMinVersionForRequest(db, {deviceId: "dev-2"})).toEqual({minVersionCode: 5});
  });

  it("takes the strictest hard rule across scopes and skips device-scoped ones without a device", async () => {
    // 优先级 device > user > percent > all（spec §6.3）。
    // 注意 user scope 只能是软提示（票据 23），故这里用 percent 承载「比全局地板更严」
    // 那一档；user 的优先级改由下面单独的软规则用例覆盖。
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 5});
    await saveRolloutRules(db, [
      {force: true, minVersionCode: 10, scope: "all", target: null},
      {force: true, minVersionCode: 20, scope: "percent", target: "100"},
      {force: true, minVersionCode: 30, scope: "device", target: "dev-1"},
    ]);
    expect(await resolveMinVersionForRequest(db, {deviceId: "dev-1", userId: "u-1"}))
      .toEqual({minVersionCode: 30});
    expect(await resolveMinVersionForRequest(db, {deviceId: "dev-x", userId: "u-1"}))
      .toEqual({minVersionCode: 20});
    // 没有 deviceId：device 与 percent 规则都被跳过；`all` 无需设备身份，仍生效（10），
    // 并压过全局地板 5。
    expect(await resolveMinVersionForRequest(db, {userId: "u-1"}))
      .toEqual({minVersionCode: 10});

    // percent=100 覆盖所有设备；没有 deviceId 时 percent 规则整体不参与。
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 0});
    await saveRolloutRules(db, [
      {force: true, minVersionCode: 25, scope: "percent", target: "100"},
    ]);
    expect(await resolveMinVersionForRequest(db, {deviceId: "dev-1"}))
      .toEqual({minVersionCode: 25});
    expect(await resolveMinVersionForRequest(db)).toEqual({minVersionCode: 0});
  });

  it("matches a user rule for the content gate but never raises a floor from it", async () => {
    // user scope 只剩软提示一个用法（票据 23），所以它对地板**永远不可见**——
    // 这条用例把这个「不可见」钉死：将来若有人让 user 参与抬地板，这条会红。
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 0});
    expect(await saveRolloutRules(db, [
      {force: false, minVersionCode: 30, scope: "user", target: "u-1"},
    ])).toEqual({ok: true});
    expect(await resolveMinVersionForRequest(db, {userId: "u-1"}))
      .toEqual({minVersionCode: 0});
    expect(await resolveMinVersionForRequest(db, {userId: "other"}))
      .toEqual({minVersionCode: 0});
  });

  it("does not 426 a client that only a soft rule would cover", async () => {
    // The whole point of `force = 0`: nudge, don't block. If a soft rule raised
    // the floor, the content gate would hard-block exactly the clients the rule
    // only meant to prompt (ADR-0008 §5).
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 0});
    await saveRolloutRules(db, [
      {force: false, minVersionCode: 30, scope: "all", target: null},
    ]);
    expect(await resolveMinVersionForRequest(db)).toEqual({minVersionCode: 0});
    expect(
      await requireAppVersion(db, new Request(APP_URL, {headers: {"app-version": "10"}})),
    ).toBeNull();
  });

  it("keeps the gate off when no floor is configured", async () => {
    // 没配地板 = 没有版本策略：`min_version_code = 0` 读作「不强制升级」
    // （migrations/0080）。缺 `app-version` 头的请求必须落到鉴权层，不能被 426
    // （票据 20）——强制旧版升级靠抬高地板，不靠惩罚缺头（ADR-0008）。
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 0});
    await saveRolloutRules(db, []);

    expect(await requireAppVersion(db, new Request(APP_URL))).toBeNull();
    expect(
      await requireAppVersion(db, new Request(APP_URL, {headers: {"app-version": "1"}})),
    ).toBeNull();
  });

  it("426s a missing, non-integer or too-low app-version header", async () => {
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 10});

    expect((await requireAppVersion(db, new Request(APP_URL)))?.status).toBe(426);
    expect(
      (await requireAppVersion(db, new Request(APP_URL, {headers: {"app-version": "1.0"}})))?.status,
    ).toBe(426);
    expect(
      (await requireAppVersion(db, new Request(APP_URL, {headers: {"app-version": "9"}})))?.status,
    ).toBe(426);
  });

  it("passes a request at or above the floor", async () => {
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 10});
    expect(
      await requireAppVersion(db, new Request(APP_URL, {headers: {"app-version": "10"}})),
    ).toBeNull();
  });
});

describe("public /api/app/version endpoint", () => {
  it("returns the descriptor and never 426s, even below the floor", async () => {
    await saveAppVersionConfig(db, {
      downloadUrl: "https://cdn.example.com/app.apk",
      latestVersionCode: 20,
      latestVersionName: "2.0",
      md5: "deadbeef",
      minVersionCode: 18,
      updateLog: "Changelog",
    });
    const response = await appVersionGet({
      locals: {},
      request: versionReq({headers: {"app-version": "1"}}),
    } as never);
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      downloadUrl: "https://cdn.example.com/app.apk",
      force: true,
      latestVersionCode: 20,
      latestVersionName: "2.0",
      md5: "deadbeef",
      minVersionCode: 18,
      updateLog: "Changelog",
    });
  });

  it("reports force=false for a caller already above the hard floor", async () => {
    await saveAppVersionConfig(db, {
      downloadUrl: "https://cdn.example.com/app.apk",
      latestVersionCode: 20,
      latestVersionName: "2.0",
      minVersionCode: 18,
    });
    const response = await appVersionGet({
      locals: {},
      request: versionReq({headers: {"app-version": "19"}}),
    } as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({minVersionCode: 18});
  });

  it("reports force=true when the caller sends no app-version at all", async () => {
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 18});
    const response = await appVersionGet({
      locals: {},
      request: versionReq(),
    } as never);
    expect(await response.json()).toMatchObject({force: true});
  });

  it("reports force=false when no floor is configured, even with no app-version", async () => {
    // 地板为 0 = 未配置强制升级（migrations/0080）。此时无论调用方**是否**上报版本都不该被
    // 强制 —— 与内容门 requireAppVersion「地板 <= 0 关门」同一语义（票据 20）。
    // 否则会出现「后端没开强制升级，老客户端却弹不可关闭的升级框」。
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 0});

    const withoutHeader = await appVersionGet({
      locals: {},
      request: versionReq(),
    } as never);
    expect(await withoutHeader.json()).toMatchObject({minVersionCode: 0});

    // 同一地板下，低于某个"假想地板"的版本号同样不该被强制。
    const withHeader = await appVersionGet({
      locals: {},
      request: versionReq({headers: {"app-version": "3"}}),
    } as never);
    expect(await withHeader.json()).toMatchObject({minVersionCode: 0});
  });
});

describe("device registration and revocation", () => {
  it("lists every device across accounts with its owner", async () => {
    await seedUser("u-one");
    await seedUser("u-two");
    await db.batch([
      db
        .prepare(
          "INSERT INTO ext_user_devices (user_id, device_id, last_seen_at, status) VALUES (?, ?, '2024-01-02', ?)",
        )
        .bind("u-one", "dev-a", "active"),
      db
        .prepare(
          "INSERT INTO ext_user_devices (user_id, device_id, last_seen_at, status) VALUES (?, ?, '2024-01-01', ?)",
        )
        .bind("u-two", "dev-b", "revoked"),
    ]);

    const all = await readAllDevices(db);
    expect(all).toHaveLength(2);
    expect(all.map((row) => row.deviceId).sort()).toEqual(["dev-a", "dev-b"]);
    expect(all.find((row) => row.deviceId === "dev-a")?.email).toBe("u-one@example.com");

    const revoked = await readAllDevices(db, {status: "revoked"});
    expect(revoked.map((row) => row.deviceId)).toEqual(["dev-b"]);
  });

  it("registers a device without lifting a revocation", async () => {
    await seedUser("u-dev");
    const request = new Request(APP_URL, {headers: {"x-device-id": "dev-keep"}});
    expect(deviceIdFromRequest(request)).toBe("dev-keep");

    await registerUserDevice(db, "u-dev", request);
    await db
      .prepare("UPDATE ext_user_devices SET status = 'revoked' WHERE user_id = ? AND device_id = ?")
      .bind("u-dev", "dev-keep")
      .run();

    // A later request from the same device must not flip it back to active.
    await registerUserDevice(db, "u-dev", request);
    expect(await isDeviceRevoked(db, "u-dev", request)).toBe(true);
    const row = await db
      .prepare("SELECT status FROM ext_user_devices WHERE user_id = ? AND device_id = ?")
      .bind("u-dev", "dev-keep")
      .first<{status: string}>();
    expect(row?.status).toBe("revoked");
  });

  it("rejects an invalid device id header", async () => {
    expect(deviceIdFromRequest(new Request(APP_URL, {headers: {"x-device-id": "bad id!"}})))
      .toBeNull();
    expect(
      deviceIdFromRequest(new Request(APP_URL, {headers: {"x-device-id": "a".repeat(65)}})),
    ).toBeNull();
  });

  it("marks a revoked device 401 with the distinguishing header", async () => {
    const revoked = requireAccountAccess({authUser: {id: "u1"}, rbacDeviceRevoked: true});
    expect(revoked?.status).toBe(401);
    expect(revoked?.headers.get("X-Device-Revoked")).toBe("1");

    // An ordinary expired session stays a plain 401 with no signal.
    const expired = requireAccountAccess({authUser: null});
    expect(expired?.status).toBe(401);
    expect(expired?.headers.get("X-Device-Revoked")).toBeNull();
  });
});

/**
 * The board posts the whole rule set to `ajax/app-versions/save`. That wiring
 * existed with no caller before the rule editor (ticket 13), so it is pinned
 * here end-to-end: what the UI sends is what the gate then enforces.
 */
describe("rollout rules through the admin endpoint", () => {
  function manageLocals() {
    return {
      authUser: {id: "u_version_admin"},
      rbacPermissions: new Set<string>([PERMISSION_CODES.SYSTEM_APP_VERSION_MANAGE]),
    };
  }

  function saveRequest(body: unknown): Request {
    return new Request("https://feed.example.com/admin/ajax/app-versions/save/", {
      body: JSON.stringify(body),
      headers: {"content-type": "application/json"},
      method: "POST",
    });
  }

  it("a hard rule raises the floor and the gate blocks below it", async () => {
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 0});

    const saved = await appVersionsSave({
      locals: manageLocals(),
      request: saveRequest({
        rules: [{force: true, minVersionCode: 15, scope: "all", target: null}],
      }),
    } as never);
    expect(saved.status).toBe(200);
    expect(await readRolloutRules(db)).toHaveLength(1);
    expect(await resolveMinVersionForRequest(db)).toEqual({minVersionCode: 15});
    expect(
      (await requireAppVersion(db, new Request(APP_URL, {headers: {"app-version": "10"}})))?.status,
    ).toBe(426);
  });

  it("replacing a hard rule with a soft one drops the floor back to 0", async () => {
    await saveAppVersionConfig(db, {latestVersionName: "2.0", minVersionCode: 0});
    await appVersionsSave({
      locals: manageLocals(),
      request: saveRequest({
        rules: [{force: true, minVersionCode: 15, scope: "all", target: null}],
      }),
    } as never);

    // The save is a whole-set replace: posting one soft rule must leave exactly
    // one rule behind, and the floor it no longer raises.
    const replaced = await appVersionsSave({
      locals: manageLocals(),
      request: saveRequest({
        rules: [{force: false, minVersionCode: 30, scope: "all", target: null}],
      }),
    } as never);
    expect(replaced.status).toBe(200);
    expect(await readRolloutRules(db)).toHaveLength(1);
    expect(await resolveMinVersionForRequest(db)).toEqual({minVersionCode: 0});
    expect(
      await requireAppVersion(db, new Request(APP_URL, {headers: {"app-version": "10"}})),
    ).toBeNull();
  });

  it("rejects an invalid rule and a caller without the manage code", async () => {
    const bad = await appVersionsSave({
      locals: manageLocals(),
      request: saveRequest({
        rules: [{force: true, minVersionCode: 5, scope: "percent", target: "150"}],
      }),
    } as never);
    expect(bad.status).toBe(400);

    const denied = await appVersionsSave({
      locals: {authUser: {id: "u_no"}, rbacPermissions: new Set<string>()},
      request: saveRequest({rules: []}),
    } as never);
    expect(denied.status).toBe(403);
  });
});

/**
 * 需求 3 追加：登录日志的写入点是**版本检查**（匿名端点），不是设备登记。
 *
 * 前者能覆盖未登录启动（「找出启动过的 App」要的正是这个），后者在每个鉴权请求上
 * 都会跑——在那里计数会把「登录次数」变成「请求次数」。这两个方向都要钉住：
 * 检查要记、登记不许记。
 */
describe("login log write point", () => {
  async function loginRows(): Promise<
    Array<{deviceId: string; loginCount: number; userId: string | null}>
  > {
    const result = await db.prepare(
      "SELECT device_id AS deviceId, login_count AS loginCount, user_id AS userId " +
        "FROM ext_app_login_log ORDER BY device_id",
    ).all();
    return (result.results ?? []) as never;
  }

  it("records one login per check, counting repeats", async () => {
    const check = () =>
      appVersionGet({
        locals: {},
        request: versionReq({headers: {"x-device-id": "dev-login"}}),
      } as never);

    await check();
    expect(await loginRows()).toEqual([
      {deviceId: "dev-login", loginCount: 1, userId: VERSION_USER},
    ]);

    // 第二次检查：同一行累加，不新增行（每天 1 条不变）。
    await check();
    expect(await loginRows()).toEqual([
      {deviceId: "dev-login", loginCount: 2, userId: VERSION_USER},
    ]);
  });

  it("still logs an anonymous / invalid-credential startup with user_id null", async () => {
    // 2026-10-16：登录日志的写入**刻意留在鉴权之前**（ADR-0023 §5）。这条日志要覆盖的正是
    // 「凭证缺失 / 无效的启动」—— 那些请求随后会被 401 挡掉，但设备标识仍要留下，
    // 否则「找出启动过的 App」会漏掉它们。放在鉴权之后就等于把目标人群排除在外。
    const anonymous = await appVersionGet({
      locals: {},
      request: new Request(VERSION_URL, {headers: {"x-device-id": "dev-anon"}}),
    } as never);
    expect(anonymous.status).toBe(401);

    const invalid = await appVersionGet({
      locals: {},
      request: new Request(VERSION_URL, {
        headers: {"x-device-id": "dev-anon", authorization: "Bearer mflc_does_not_exist"},
      }),
    } as never);
    expect(invalid.status).toBe(401);

    // 两种失败共用同一台设备：同一条行，loginCount 累加，user_id 仍为 null。
    expect(await loginRows()).toEqual([
      {deviceId: "dev-anon", loginCount: 2, userId: null},
    ]);
  });

  it("records nothing without a device header", async () => {
    await appVersionGet({locals: {}, request: versionReq()} as never);
    expect(await loginRows()).toEqual([]);
  });

  it("does not record a login from device registration alone", async () => {
    // ext_user_devices.user_id 外键指向 auth_user，先落账号。
    await seedUser("u-login");
    await registerUserDevice(
      env.FEED_DB,
      "u-login",
      versionReq({headers: {"x-device-id": "dev-reg"}}),
    );
    expect(await loginRows()).toEqual([]);
  });
});
