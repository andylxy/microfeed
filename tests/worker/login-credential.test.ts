import {env} from "cloudflare:workers";
import {beforeEach, describe, expect, it} from "vitest";

import {
  createAdminRbacUserCredential,
  getAdminRbacUserCredentials,
  revokeAdminRbacUserCredential,
} from "@/server/admin/rbac-handlers";
import {writeApiAccessLog} from "@/server/api/access";
import {decideLoginCredentialApiRequest} from "@/server/api/credential-bearer";
import {createMicrofeedAuth} from "@/server/auth/better-auth";
import {
  handleCredentialLogin,
  isAdminCredentialLoginPath,
} from "@/server/auth/credential-login";
import {
  countLoginCredentialsForUser,
  createLoginCredential,
  listLoginCredentialsForUser,
  markLoginCredentialUsed,
  revokeLoginCredential,
  verifiedLoginCredentialFromRow,
  verifyLoginCredentialToken,
} from "@/server/auth/login-credentials";
import {createLoginSessionCookies} from "@/server/auth/login-session";
import {LOGIN_FAILURE} from "@/server/rate-limit/kinds";
import {quotaSelectStatement} from "@/server/rbac/app-quota";
import {permissionId} from "@/server/rbac/seed";
import {refreshUserSnapshotStatements} from "@/server/rbac/snapshot";
import {registerUserDevice} from "@/server/rbac/resolve";
import {MAX_LOGIN_CREDENTIALS_PER_USER} from "@/shared/LoginCredential";

const ORIGIN = "https://feed.example.com";
const ADMIN = `${ORIGIN}/admin`;
const LOGIN_URL = `${ADMIN}/ajax/auth/credential-login`;
const CREDS_URL = `${ADMIN}/ajax/rbac/user-credentials`;
const CREATE_URL = `${ADMIN}/ajax/rbac/user-credential-create`;
const REVOKE_URL = `${ADMIN}/ajax/rbac/user-credential-revoke`;

/** Minimal `App.Locals` shape the RBAC guard reads. */
function locals(userId: string, permissions: string[] = []) {
  return {
    authUser: {id: userId, role: null},
    rbacBanned: false,
    rbacDeviceRevoked: false,
    rbacMustChangePassword: false,
    rbacPermissions: new Set(permissions),
  };
}

async function seedUser(id: string, role = "user", banned = 0): Promise<void> {
  await env.FEED_DB.prepare(
    'INSERT INTO "auth_user" (id, name, email, emailVerified, createdAt, updatedAt, role, banned) ' +
      "VALUES (?, ?, ?, 1, '2024-01-01', '2024-01-01', ?, ?)",
  ).bind(id, id.toUpperCase(), `${id}@example.com`, role, banned).run();
}

/** 夹具用原生 SQL 改真源表，需同步权限快照（ADR-0053）。 */
async function refreshSnapshot(userId: string): Promise<void> {
  await env.FEED_DB.batch(refreshUserSnapshotStatements(env.FEED_DB, userId));
}

async function grantRole(userId: string, roleId: string): Promise<void> {
  await env.FEED_DB.prepare(
    "INSERT OR IGNORE INTO ext_user_roles (user_id, role_id) VALUES (?, ?)",
  ).bind(userId, roleId).run();
  await refreshSnapshot(userId);
}

// 给账号挂一个合成角色并授予一组权限码；码行不存在时补建（INSERT OR IGNORE），
// 使本测试不依赖 seed 是否已写入这些码。
async function grantCodes(userId: string, codes: string[]): Promise<void> {
  const roleId = `r_test_${userId}`;
  await env.FEED_DB.prepare(
    "INSERT OR IGNORE INTO ext_roles (id, code, name) VALUES (?, ?, ?)",
  ).bind(roleId, roleId, roleId).run();
  await grantRole(userId, roleId);
  for (const code of codes) {
    // 复用 seed 的 id 公式，不在本文件重写第三份 `p_${code.replace(...)}`。
    const permId = permissionId(code);
    await env.FEED_DB.prepare(
      "INSERT OR IGNORE INTO ext_permissions (id, code, name) VALUES (?, ?, ?)",
    ).bind(permId, code, code).run();
    const row = await env.FEED_DB
      .prepare("SELECT id FROM ext_permissions WHERE code = ?")
      .bind(code)
      .first<{id: string}>();
    if (!row) throw new Error(`permission row missing for ${code}`);
    await env.FEED_DB.prepare(
      "INSERT OR IGNORE INTO ext_role_permissions (role_id, permission_id) VALUES (?, ?)",
    ).bind(roleId, row.id).run();
  }
  await refreshSnapshot(userId);
}

beforeEach(async () => {
  await env.FEED_DB.batch([
    env.FEED_DB.prepare("DELETE FROM ext_api_access_log"),
    env.FEED_DB.prepare(
      "DELETE FROM ext_rate_limit WHERE kind IN ('login-failure', 'app-quota', 'replay-nonce')",
    ),
    env.FEED_DB.prepare("DELETE FROM ext_login_credentials"),
    env.FEED_DB.prepare("DELETE FROM ext_user_roles"),
    env.FEED_DB.prepare('DELETE FROM "auth_session"'),
    env.FEED_DB.prepare('DELETE FROM "auth_user"'),
  ]);
});

describe("login credential storage", () => {
  it("issues a re-displayable token and lists it", async () => {
    await seedUser("u1");
    const created = await createLoginCredential(env.FEED_DB, {
      name: "CI deploy",
      userId: "u1",
    });
    expect(created.secret.startsWith("mflc_")).toBe(true);
    expect(created.revoked).toBe(false);
    expect(created.expiresAtMs).toBeNull();

    const list = await listLoginCredentialsForUser(env.FEED_DB, "u1");
    expect(list).toHaveLength(1);
    // The token is re-readable by design, not shown-once.
    expect(list[0]?.secret).toBe(created.secret);
  });

  it("verifies a live token and rejects revoked / expired / unknown", async () => {
    await seedUser("u1");
    const live = await createLoginCredential(env.FEED_DB, {
      name: "live",
      userId: "u1",
    });
    await expect(verifyLoginCredentialToken(env.FEED_DB, live.secret))
      .resolves.toEqual({banned: false, credentialId: live.id, userId: "u1"});

    const revoked = await createLoginCredential(env.FEED_DB, {
      name: "revoked",
      userId: "u1",
    });
    await revokeLoginCredential(env.FEED_DB, "u1", revoked.id);
    await expect(verifyLoginCredentialToken(env.FEED_DB, revoked.secret))
      .resolves.toBeNull();

    const expired = await createLoginCredential(env.FEED_DB, {
      expiresAtMs: Date.now() - 1_000,
      name: "expired",
      userId: "u1",
    });
    await expect(verifyLoginCredentialToken(env.FEED_DB, expired.secret))
      .resolves.toBeNull();

    await expect(verifyLoginCredentialToken(env.FEED_DB, "mflc_deadbeef"))
      .resolves.toBeNull();
    // A plain API key is not a login credential.
    await expect(verifyLoginCredentialToken(env.FEED_DB, "mf_abc"))
      .resolves.toBeNull();
  });

  it("reports the ban flag from the same lookup", async () => {
    await seedUser("u_live_ban");
    const live = await createLoginCredential(env.FEED_DB, {
      name: "live",
      userId: "u_live_ban",
    });
    const before = await verifyLoginCredentialToken(env.FEED_DB, live.secret);
    expect(before?.banned).toBe(false);

    await seedUser("u_flagged", "user", 1);
    const flagged = await createLoginCredential(env.FEED_DB, {
      name: "flagged",
      userId: "u_flagged",
    });
    const after = await verifyLoginCredentialToken(env.FEED_DB, flagged.secret);
    expect(after?.banned).toBe(true);

    // 凭证指向已删除账号：`auth_user` 缺行按封禁处理，与 `accountIsBlocked` 同口径。
    // ext_login_credentials.user_id 是无 CASCADE 的外键（0036），删账号必须先删
    // 凭证行，库里造不出孤儿凭证；这一分支由导出的行判定函数覆盖。
    expect(
      verifiedLoginCredentialFromRow({
        account_id: null,
        banned: null,
        expires_at_ms: null,
        id: live.id,
        revoked: 0,
        user_id: "u_live_ban",
      })?.banned,
    ).toBe(true);
  });

  it("caps a user at the configured maximum and frees a slot on revoke", async () => {
    await seedUser("u1");
    const issued = [];
    for (let index = 0; index < MAX_LOGIN_CREDENTIALS_PER_USER; index += 1) {
      issued.push(
        await createLoginCredential(env.FEED_DB, {
          name: `c${index}`,
          userId: "u1",
        }),
      );
    }
    await expect(
      createLoginCredential(env.FEED_DB, {name: "over", userId: "u1"}),
    ).rejects.toThrow();
    expect(await countLoginCredentialsForUser(env.FEED_DB, "u1")).toBe(
      MAX_LOGIN_CREDENTIALS_PER_USER,
    );

    await revokeLoginCredential(env.FEED_DB, "u1", issued[0]!.id);
    await expect(
      createLoginCredential(env.FEED_DB, {name: "after revoke", userId: "u1"}),
    ).resolves.toBeTruthy();
  });
});

describe("login session cookie", () => {
  it("is accepted back by better-auth getSession", async () => {
    await seedUser("u_cookie");
    const cookies = await createLoginSessionCookies(
      env,
      new Request(LOGIN_URL),
      "u_cookie",
    );
    expect(cookies).toHaveLength(1);
    const cookiePair = cookies[0]!.split(";")[0]!;
    const auth = createMicrofeedAuth(env, new Request(LOGIN_URL));
    const session = await auth.api.getSession({
      headers: new Headers({cookie: cookiePair}),
    });
    expect(session?.user?.id).toBe("u_cookie");
  });
});

describe("user-credential endpoints", () => {
  it("lets a caller manage their own credentials without the manage grant", async () => {
    await seedUser("u_self");
    const response = await createAdminRbacUserCredential({
      locals: locals("u_self"),
      request: new Request(CREATE_URL, {
        body: JSON.stringify({name: "self"}),
        headers: {origin: ORIGIN},
        method: "POST",
      }),
    } as never);
    expect(response.status).toBe(201);
    const board = await response.json() as {
      credentials: unknown[];
      userId: string;
    };
    expect(board.userId).toBe("u_self");
    expect(board.credentials).toHaveLength(1);
  });

  it("requires system:user:manage to manage another account", async () => {
    await seedUser("u_admin");
    await seedUser("u_other");
    const payload = {name: "x", userId: "u_other"};

    const denied = await createAdminRbacUserCredential({
      locals: locals("u_admin"),
      request: new Request(CREATE_URL, {
        body: JSON.stringify(payload),
        method: "POST",
      }),
    } as never);
    expect(denied.status).toBe(403);

    const allowed = await createAdminRbacUserCredential({
      locals: locals("u_admin", ["system:user:manage"]),
      request: new Request(CREATE_URL, {
        body: JSON.stringify(payload),
        method: "POST",
      }),
    } as never);
    expect(allowed.status).toBe(201);
  });

  it("lists and revokes through the endpoints", async () => {
    await seedUser("u_admin");
    const perms = ["system:user:manage"];
    await createAdminRbacUserCredential({
      locals: locals("u_admin", perms),
      request: new Request(CREATE_URL, {
        body: JSON.stringify({name: "k"}),
        method: "POST",
      }),
    } as never);

    const listed = await getAdminRbacUserCredentials({
      locals: locals("u_admin", perms),
      request: new Request(CREDS_URL, {method: "GET"}),
      url: new URL(CREDS_URL),
    } as never);
    const board = await listed.json() as {
      credentials: {id: string; revoked: boolean}[];
    };
    expect(board.credentials).toHaveLength(1);

    const revoked = await revokeAdminRbacUserCredential({
      locals: locals("u_admin", perms),
      request: new Request(REVOKE_URL, {
        body: JSON.stringify({credentialId: board.credentials[0]!.id}),
        method: "POST",
      }),
    } as never);
    const after = await revoked.json() as {credentials: {revoked: boolean}[]};
    expect(after.credentials[0]?.revoked).toBe(true);
  });
});

describe("credential sign-in endpoint", () => {
  it("recognizes its own path", () => {
    // `adminUrl` always adds a trailing slash, so the real pathname has one.
    expect(
      isAdminCredentialLoginPath("/admin/ajax/auth/credential-login/", "admin"),
    ).toBe(true);
    expect(isAdminCredentialLoginPath("/admin/ajax/rbac/users/", "admin")).toBe(
      false,
    );
  });

  it("exchanges a body token for a cookie better-auth accepts", async () => {
    await seedUser("u_login");
    // 后台登录门读权限快照的 admin_login_allowed（ADR-0053）；零角色账号
    // 没有快照行，需挂一个允许登录后台的角色。
    await grantRole("u_login", "r_editor");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "login",
      userId: "u_login",
    });
    const response = await handleCredentialLogin(
      new Request(LOGIN_URL, {
        body: JSON.stringify({token: credential.secret}),
        headers: {origin: ORIGIN},
        method: "POST",
      }),
    );
    expect(response.status).toBe(200);
    const cookies = response.headers.getSetCookie();
    expect(cookies.length).toBeGreaterThan(0);

    const auth = createMicrofeedAuth(env, new Request(LOGIN_URL));
    const session = await auth.api.getSession({
      headers: new Headers({cookie: cookies[0]!.split(";")[0]!}),
    });
    expect(session?.user?.id).toBe("u_login");
  });

  it("accepts a header bearer without an Origin (programmatic sign-in)", async () => {
    await seedUser("u_header");
    // 同上：凭证换会话要过后台登录门，夹具需带允许登录的角色。
    await grantRole("u_header", "r_editor");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "hdr",
      userId: "u_header",
    });
    const response = await handleCredentialLogin(
      new Request(LOGIN_URL, {
        headers: {authorization: `Bearer ${credential.secret}`},
        method: "POST",
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
  });

  it("rejects a cross-origin body post", async () => {
    await seedUser("u_x");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "x",
      userId: "u_x",
    });
    const response = await handleCredentialLogin(
      new Request(LOGIN_URL, {
        body: JSON.stringify({token: credential.secret}),
        headers: {origin: "https://evil.example.com"},
        method: "POST",
      }),
    );
    expect(response.status).toBe(403);
  });

  it("rejects unknown, revoked, and expired tokens", async () => {
    await seedUser("u_bad");
    const revoked = await createLoginCredential(env.FEED_DB, {
      name: "r",
      userId: "u_bad",
    });
    await revokeLoginCredential(env.FEED_DB, "u_bad", revoked.id);
    const expired = await createLoginCredential(env.FEED_DB, {
      expiresAtMs: Date.now() - 1,
      name: "e",
      userId: "u_bad",
    });

    for (const token of ["mflc_nope", revoked.secret, expired.secret]) {
      const response = await handleCredentialLogin(
        new Request(LOGIN_URL, {
          body: JSON.stringify({token}),
          headers: {origin: ORIGIN},
          method: "POST",
        }),
      );
      expect(response.status).toBe(401);
    }
  });

  it("refuses a banned account", async () => {
    await seedUser("u_banned", "user", 1);
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "b",
      userId: "u_banned",
    });
    const response = await handleCredentialLogin(
      new Request(LOGIN_URL, {
        body: JSON.stringify({token: credential.secret}),
        headers: {origin: ORIGIN},
        method: "POST",
      }),
    );
    expect(response.status).toBe(401);
  });

  it("throttles repeated failures", async () => {
    await seedUser("u_t");
    let status = 0;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const response = await handleCredentialLogin(
        new Request(LOGIN_URL, {
          body: JSON.stringify({token: "mflc_wrong"}),
          headers: {"cf-connecting-ip": "203.0.113.9", origin: ORIGIN},
          method: "POST",
        }),
      );
      status = response.status;
    }
    expect(status).toBe(429);
  });
});

describe("sessionless API bearer", () => {
  it("allows a read the account is permitted to make", async () => {
    await seedUser("u_editor");
    await grantRole("u_editor", "r_editor");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_editor",
    });
    const result = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/items/`, {
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/items/",
    );
    expect(result.kind).toBe("allow");
  });

  it("returns the quota row the caller prefetched in the second batch", async () => {
    await seedUser("u_quota_prefetch");
    await grantRole("u_quota_prefetch", "r_editor");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_quota_prefetch",
    });
    const resetAtMs = Date.now() + 60_000;
    await env.FEED_DB.prepare(
      "INSERT OR REPLACE INTO ext_rate_limit " +
        "(kind, key, count, expires_at_ms) VALUES ('app-quota', ?, 3, ?)",
    ).bind(credential.id, resetAtMs).run();

    const result = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/items/`, {
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/items/",
      {quotaSelect: (id) => quotaSelectStatement(env.FEED_DB, id)},
    );
    expect(result.kind).toBe("allow");
    expect(result.kind === "allow" ? result.quota : undefined).toEqual({
      credentialId: credential.id,
      row: {count: 3, expires_at_ms: resetAtMs},
    });

    // 没要求计数的路径不带配额结果，也就不执行那次 SELECT。
    const plain = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/items/`, {
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/items/",
    );
    expect(plain.kind === "allow" ? plain.quota : "missing").toBeUndefined();
  });

  it("rejects a banned account without a second account lookup", async () => {
    await seedUser("u_bearer_ban", "user", 1);
    await grantRole("u_bearer_ban", "r_editor");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_bearer_ban",
    });
    const result = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/items/`, {
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/items/",
    );
    expect(result.kind).toBe("unauthorized");
  });

  it("forbids a write the account's role withholds", async () => {
    // The editor role holds content:chapter:create / update but deliberately not
    // content:chapter:delete, so the per-method split must keep the delete
    // denied instead of letting any write through (ADR-0009).
    await seedUser("u_editor_delete");
    await grantRole("u_editor_delete", "r_editor");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_editor_delete",
    });
    const result = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/items/abc123/`, {
        method: "DELETE",
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/items/abc123/",
    );
    expect(result.kind).toBe("forbidden");
  });

  it("gates the formerly-open domains on their manage code (A1)", async () => {
    // A1: pages / site-files / media_files used to fall through to the upstream
    // OAuth-scope model, which this path read as "no code required" — any
    // credential could call them. They now map to their manage code, so an
    // account with no grants is forbidden and a wildcard holder is allowed.
    await seedUser("u_no_grants");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_no_grants",
    });
    const denied = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/pages/`, {
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/pages/",
    );
    expect(denied.kind).toBe("forbidden");

    await seedUser("u_page_admin");
    await grantRole("u_page_admin", "r_super_admin");
    const adminCredential = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_page_admin",
    });
    const allowed = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/pages/`, {
        headers: {authorization: `Bearer ${adminCredential.secret}`},
      }),
      "/api/v1/pages/",
    );
    expect(allowed.kind).toBe("allow");
  });

  it("forbids a resource the account has no grant for", async () => {
    await seedUser("u_plain");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_plain",
    });
    const result = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/items/`, {
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/items/",
    );
    expect(result.kind).toBe("forbidden");
  });

  it("rejects a revoked token and reports an unknown path", async () => {
    await seedUser("u_rev");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_rev",
    });
    await revokeLoginCredential(env.FEED_DB, "u_rev", credential.id);

    const revoked = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/items/`, {
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/items/",
    );
    expect(revoked.kind).toBe("unauthorized");

    const missing = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/nope/`, {
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/nope/",
    );
    expect(missing.kind).toBe("notFound");
  });

  it("gates each mobile app content endpoint on its own content-domain code", async () => {
    // The mobile app namespace (spec §6) is registered as integration paths;
    // migration 0131 起 `DOMAIN_RULES` 逐端点分发门码，无兜底（fail-closed）。
    // An account with no grants is forbidden (proving the path is classified +
    // mapped, not merely notFound); a wildcard holder is allowed. The app's
    // pre-auth endpoints are deliberately not integration paths — `notFound`
    // here, which the middleware turns into anonymous access.
    await seedUser("u_mobile_none");
    const plain = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_mobile_none",
    });
    const denied = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/AppBookRequest/GetNav/`, {
        headers: {authorization: `Bearer ${plain.secret}`},
      }),
      "/api/AppBookRequest/GetNav/",
    );
    expect(denied.kind).toBe("forbidden");

    // 单码持有者恰好过对应端点的门；跨域请求仍被拒（GetNav 的码不开 GetBookIdFang）。
    await seedUser("u_nav_only");
    await grantCodes("u_nav_only", ["app:nav:read"]);
    const navOnly = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_nav_only",
    });
    const navAllowed = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/AppBookRequest/GetNav/`, {
        headers: {authorization: `Bearer ${navOnly.secret}`},
      }),
      "/api/AppBookRequest/GetNav/",
    );
    expect(navAllowed.kind).toBe("allow");
    const crossDenied = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/AppBookRequest/GetBookIdFang/`, {
        headers: {authorization: `Bearer ${navOnly.secret}`},
      }),
      "/api/AppBookRequest/GetBookIdFang/",
    );
    expect(crossDenied.kind).toBe("forbidden");

    await seedUser("u_mobile_ok");
    await grantRole("u_mobile_ok", "r_super_admin");
    const admin = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_mobile_ok",
    });
    const allowed = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/AppBookRequest/GetBookChapter/`, {
        headers: {authorization: `Bearer ${admin.secret}`},
      }),
      "/api/AppBookRequest/GetBookChapter/",
    );
    expect(allowed.kind).toBe("allow");

    const loginPath = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/AppBookRequest/login/`, {
        method: "POST",
        headers: {authorization: `Bearer ${admin.secret}`},
      }),
      "/api/AppBookRequest/login/",
    );
    expect(loginPath.kind).toBe("notFound");
  });

  it("gates the search-permission endpoint on either search code", async () => {
    // The search-permission endpoint (DESIGN §5.2) is an integration path whose
    // path gate is the any-of pair `app:search:global` / `app:search:book`;
    // the per-code global/book decision happens in the handler. No bearer →
    // unauthorized; a credential whose account holds no search code → forbidden;
    // a wildcard account (super_admin) clears the path gate → allow.
    await seedUser("u_search_none");
    const plain = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_search_none",
    });
    const denied = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/app/search-permission/`, {
        headers: {authorization: `Bearer ${plain.secret}`},
      }),
      "/api/app/search-permission/",
    );
    expect(denied.kind).toBe("forbidden");

    await seedUser("u_search_ok");
    await grantRole("u_search_ok", "r_super_admin");
    const admin = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_search_ok",
    });
    const allowed = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/app/search-permission/`, {
        headers: {authorization: `Bearer ${admin.secret}`},
      }),
      "/api/app/search-permission/",
    );
    expect(allowed.kind).toBe("allow");

    const noBearer = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/app/search-permission/`),
      "/api/app/search-permission/",
    );
    expect(noBearer.kind).toBe("unauthorized");
  });

  it("gates the mingci endpoints on app:mingci:view", async () => {
    // GetAllMingCi 与 mingci-permission 同码：数据与它的查看权同权（0131）。
    await seedUser("u_mingci_none");
    const plain = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_mingci_none",
    });
    const denied = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/AppBookRequest/GetAllMingCi/`, {
        headers: {authorization: `Bearer ${plain.secret}`},
      }),
      "/api/AppBookRequest/GetAllMingCi/",
    );
    expect(denied.kind).toBe("forbidden");

    await seedUser("u_mingci_ok");
    await grantCodes("u_mingci_ok", ["app:mingci:view"]);
    const holder = await createLoginCredential(env.FEED_DB, {
      name: "api",
      userId: "u_mingci_ok",
    });
    const allowed = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/AppBookRequest/GetAllMingCi/`, {
        headers: {authorization: `Bearer ${holder.secret}`},
      }),
      "/api/AppBookRequest/GetAllMingCi/",
    );
    expect(allowed.kind).toBe("allow");
  });

  it("throttles the search-permission endpoint per client address (429)", async () => {
    // 票据 0002 验收的三态齐全：无 Bearer → 401 / 缺搜索双码 → 403 /
    // 被限流 → 429。限流按 client address 计入，只有**无法解析**的 token 才算
    // 一次爆破失败（见 credential-bearer.ts），所以这里连打错误 token。
    let kind = "";
    for (
      let attempt = 0;
      attempt < LOGIN_FAILURE.max + 2;
      attempt += 1
    ) {
      const result = await decideLoginCredentialApiRequest(
        env.FEED_DB,
        new Request(`${ORIGIN}/api/app/search-permission/`, {
          headers: {
            authorization: "Bearer mflc_wrong",
            "cf-connecting-ip": "203.0.113.91",
          },
        }),
        "/api/app/search-permission/",
      );
      kind = result.kind;
    }
    expect(kind).toBe("throttled");
  });
});

describe("login credential usage tracking", () => {
  it("records usage only once a call is authorized", async () => {
    await seedUser("u_used");
    await grantRole("u_used", "r_editor");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "used",
      userId: "u_used",
    });

    // Verifying a token is not using it: the dashboard's "last used" column
    // must not light up for a call that was never authorized.
    await verifyLoginCredentialToken(env.FEED_DB, credential.secret);
    const before = await listLoginCredentialsForUser(env.FEED_DB, "u_used");
    expect(before[0]?.lastUsedAtMs).toBeNull();

    const allowed = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/items/`, {
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/items/",
    );
    if (allowed.kind !== "allow") {
      throw new Error(`expected allow, got ${allowed.kind}`);
    }
    // The decision carries what the audit trail needs.
    expect(allowed.attribution).toMatchObject({
      apiKeyId: null,
      credentialId: credential.id,
      userId: "u_used",
    });
    // 决策本身不再写 last_used（改由 middleware 在 allow 之后经 waitUntil 标记），
    // 夹具直接调决策函数时，记录由调用方显式 stamp。
    const beforeStamp = await listLoginCredentialsForUser(env.FEED_DB, "u_used");
    expect(beforeStamp[0]?.lastUsedAtMs).toBeNull();
    await markLoginCredentialUsed(env.FEED_DB, credential.id);
    const after = await listLoginCredentialsForUser(env.FEED_DB, "u_used");
    expect(typeof after[0]?.lastUsedAtMs).toBe("number");
  });

  it("leaves usage unrecorded when authorization denies the call", async () => {
    await seedUser("u_denied");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "denied",
      userId: "u_denied",
    });
    const denied = await decideLoginCredentialApiRequest(
      env.FEED_DB,
      new Request(`${ORIGIN}/api/v1/items/`, {
        headers: {authorization: `Bearer ${credential.secret}`},
      }),
      "/api/v1/items/",
    );
    if (denied.kind !== "forbidden") {
      throw new Error(`expected forbidden, got ${denied.kind}`);
    }
    expect(denied.attribution).toMatchObject({
      credentialId: credential.id,
      userId: "u_denied",
    });
    const list = await listLoginCredentialsForUser(env.FEED_DB, "u_denied");
    expect(list[0]?.lastUsedAtMs).toBeNull();
  });

  it("stamps an explicit mark with the current time", async () => {
    await seedUser("u_mark");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "mark",
      userId: "u_mark",
    });
    await markLoginCredentialUsed(env.FEED_DB, credential.id);
    const list = await listLoginCredentialsForUser(env.FEED_DB, "u_mark");
    expect(list[0]?.lastUsedAtMs).toBeGreaterThan(0);
  });
});

describe("sessionless bearer throttling", () => {
  it("throttles repeated invalid tokens per client address", async () => {
    await seedUser("u_throttle");
    let kind = "";
    for (
      let attempt = 0;
      attempt < LOGIN_FAILURE.max + 2;
      attempt += 1
    ) {
      const result = await decideLoginCredentialApiRequest(
        env.FEED_DB,
        new Request(`${ORIGIN}/api/v1/items/`, {
          headers: {
            authorization: "Bearer mflc_wrong",
            "cf-connecting-ip": "203.0.113.77",
          },
        }),
        "/api/v1/items/",
      );
      kind = result.kind;
    }
    expect(kind).toBe("throttled");
  });

  it("does not count an authorization denial as a failed attempt", async () => {
    await seedUser("u_nothrottle");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "n",
      userId: "u_nothrottle",
    });
    for (
      let attempt = 0;
      attempt < LOGIN_FAILURE.max + 2;
      attempt += 1
    ) {
      const result = await decideLoginCredentialApiRequest(
        env.FEED_DB,
        new Request(`${ORIGIN}/api/v1/items/`, {
          headers: {
            authorization: `Bearer ${credential.secret}`,
            "cf-connecting-ip": "203.0.113.78",
          },
        }),
        "/api/v1/items/",
      );
      expect(result.kind).toBe("forbidden");
    }
  });
});

describe("api access audit", () => {
  it("attributes a credential call to the credential", async () => {
    await seedUser("u_audit");
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "audit",
      userId: "u_audit",
    });
    await writeApiAccessLog(
      env.FEED_DB,
      {
        apiKeyId: null,
        credentialId: credential.id,
        permissionCode: "content:chapter:read",
        userId: "u_audit",
      },
      "GET",
      "/api/v1/items/",
      false,
      403,
    );
    const row = await env.FEED_DB.prepare(
      "SELECT api_key_id, credential_id, granted, status FROM ext_api_access_log",
    ).first<{
      api_key_id: string | null;
      credential_id: string | null;
      granted: number;
      status: number;
    }>();
    expect(row).toMatchObject({
      api_key_id: null,
      credential_id: credential.id,
      granted: 0,
      status: 403,
    });
  });

  it("keeps writing a keyed call without a credential id", async () => {
    await writeApiAccessLog(
      env.FEED_DB,
      {
        apiKeyId: "key_1",
        permissionCode: "content:chapter:read",
        userId: "u_audit_key",
      },
      "POST",
      "/api/v1/items/",
      true,
      200,
    );
    const row = await env.FEED_DB.prepare(
      "SELECT api_key_id, credential_id FROM ext_api_access_log",
    ).first<{api_key_id: string | null; credential_id: string | null}>();
    expect(row).toMatchObject({api_key_id: "key_1", credential_id: null});
  });
});

describe("credential expiry", () => {
  it("stores the requested expiry, and none when omitted", async () => {
    await seedUser("u_exp");
    const expiresAtMs = Date.now() + 30 * 24 * 60 * 60 * 1000;
    const withExpiry = await createAdminRbacUserCredential({
      locals: locals("u_exp"),
      request: new Request(CREATE_URL, {
        body: JSON.stringify({expiresAtMs, name: "exp"}),
        headers: {origin: ORIGIN},
        method: "POST",
      }),
    } as never);
    const expiring = await withExpiry.json() as {
      credentials: {expiresAtMs: number | null}[];
    };
    expect(expiring.credentials[0]?.expiresAtMs).toBe(expiresAtMs);

    const withoutExpiry = await createAdminRbacUserCredential({
      locals: locals("u_exp"),
      request: new Request(CREATE_URL, {
        body: JSON.stringify({name: "forever"}),
        headers: {origin: ORIGIN},
        method: "POST",
      }),
    } as never);
    const forever = await withoutExpiry.json() as {
      credentials: {expiresAtMs: number | null; name: string}[];
    };
    const stored = forever.credentials.find((entry) => entry.name === "forever");
    expect(stored?.expiresAtMs).toBeNull();
  });
});

describe("hot-path write throttles (ADR-0049 D4)", () => {
  it("skips last_used_at_ms writes within the 60s window", async () => {
    await seedUser("u_throttle");
    // 节流路径只消费 user_id，无需角色：挂角色反而要求 ext_roles 行存在。
    const credential = await createLoginCredential(env.FEED_DB, {
      name: "throttled",
      userId: "u_throttle",
    });

    // 新行 last_used 为 NULL：首次调用写一次。
    await markLoginCredentialUsed(env.FEED_DB, credential.id);
    const first = await env.FEED_DB.prepare(
      "SELECT last_used_at_ms FROM ext_login_credentials WHERE id = ?",
    ).bind(credential.id).first<{last_used_at_ms: number}>();

    // 60s 窗口内再调用：last_used_at_ms 保持首次的值（0 行写）。
    await markLoginCredentialUsed(env.FEED_DB, credential.id);
    const second = await env.FEED_DB.prepare(
      "SELECT last_used_at_ms FROM ext_login_credentials WHERE id = ?",
    ).bind(credential.id).first<{last_used_at_ms: number}>();
    expect(second?.last_used_at_ms).toBe(first?.last_used_at_ms);

    // 把行拨回 61s 前：下一次调用恢复写入。
    await env.FEED_DB.prepare(
      "UPDATE ext_login_credentials SET last_used_at_ms = ? WHERE id = ?",
    ).bind(Date.now() - 61_000, credential.id).run();
    await markLoginCredentialUsed(env.FEED_DB, credential.id);
    const third = await env.FEED_DB.prepare(
      "SELECT last_used_at_ms FROM ext_login_credentials WHERE id = ?",
    ).bind(credential.id).first<{last_used_at_ms: number}>();
    expect((third?.last_used_at_ms ?? 0)).toBeGreaterThan(
      Date.now() - 61_000,
    );
  });

  it("skips device last_seen writes within the 5min window and never lifts revocation", async () => {
    await seedUser("u_device");
    const request = new Request(`${ORIGIN}/api/v1/feed/`, {
      headers: {"x-device-id": "devicethrottle01"},
    });

    // 首次：登记为 active。
    await registerUserDevice(env.FEED_DB, "u_device", request);
    const row = () => env.FEED_DB.prepare(
      "SELECT last_seen_at, status FROM ext_user_devices " +
        "WHERE user_id = 'u_device' AND device_id = 'devicethrottle01'",
    ).first<{last_seen_at: string; status: string}>();
    const first = await row();
    expect(first?.status).toBe("active");

    // 5 分钟窗口内重复请求：last_seen_at 不变（0 行写）。
    await registerUserDevice(env.FEED_DB, "u_device", request);
    expect((await row())?.last_seen_at).toBe(first?.last_seen_at);

    // 超窗口后写回；先把行拨旧再吊销——写回只动 last_seen_at，吊销不解除。
    await env.FEED_DB.prepare(
      "UPDATE ext_user_devices SET last_seen_at = ? " +
        "WHERE user_id = 'u_device' AND device_id = 'devicethrottle01'",
    ).bind(new Date(Date.now() - 6 * 60_000).toISOString()).run();
    await env.FEED_DB.prepare(
      "UPDATE ext_user_devices SET status = 'revoked' " +
        "WHERE user_id = 'u_device' AND device_id = 'devicethrottle01'",
    ).run();
    await registerUserDevice(env.FEED_DB, "u_device", request);
    const after = await row();
    expect(after?.status).toBe("revoked");
    expect(after?.last_seen_at).not.toBe(
      new Date(Date.now() - 6 * 60_000).toISOString(),
    );
  });
});
