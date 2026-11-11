import {env} from "cloudflare:workers";
import type {APIContext, APIRoute} from "astro";
import {beforeEach, describe, expect, it} from "vitest";

import {
  addLegacyApiDeprecationHeaders,
  apiPathDetails,
  decideApiRequest,
} from "@/server/api/access";
import {legacyApiReferenceRedirect} from "@/server/api/reference";
import {API_BASE_PATH, LEGACY_API_DEPRECATION} from "@/shared/ApiVersion";
import * as legacyChannel from "@/pages/api/channels/[channelId]/index";
import * as legacyApiDocs from "@/pages/api/index";
import * as legacyMedia from "@/pages/api/media_files/presigned_urls/index";
import * as legacyOpenApiHtml from "@/pages/api/openapi.html";
import * as legacyOpenApiJson from "@/pages/api/openapi.json";
import * as legacyOpenApiYaml from "@/pages/api/openapi.yaml";
import * as versionedChannel from "@/pages/api/v1/channels/[channelId]/index";
import * as versionedMedia from "@/pages/api/v1/media_files/presigned_urls/index";
import {
  readApiAccessSettings,
  updateApiAccessSettings,
} from "@/server/api/api-keys";

// ADR-0075 下线了 API Key 直连通道（createApiKey / lookupApiKeyBySecret 及
// `decideApiRequest` 的 keyRow 分支均已删除），因此原先覆盖「named API key 鉴权」
// 的用例整体移除。settings 开关、公开文档开关与路由 alias 仍走原逻辑，予以保留。

const ORIGIN = "https://feed.example.com";

beforeEach(async () => {
  await env.FEED_DB.prepare(
    "DELETE FROM settings WHERE category = 'apiSettings'",
  ).run();
});

function request(
  pathname: string,
  headers: HeadersInit = {},
): Request {
  return new Request(`${ORIGIN}${pathname}`, {headers});
}

async function callRoute(handler: APIRoute, url: string): Promise<Response> {
  return handler({url: new URL(url)} as APIContext);
}

describe("API access decisions", () => {
  it("defaults both API access and the public reference to off", async () => {
    expect(await readApiAccessSettings(env.FEED_DB)).toEqual({
      enabled: false,
      publicDocsEnabled: false,
    });
    expect(await decideApiRequest(
      env.FEED_DB,
      request(`${API_BASE_PATH}openapi.json`),
      `${API_BASE_PATH}openapi.json`,
    )).toBe("not-found");
  });

  it("preserves the existing-installation public-reference default", async () => {
    await env.FEED_DB.prepare(
      "INSERT INTO settings (category, data) VALUES ('apiSettings', ?)",
    ).bind(JSON.stringify({enabled: true})).run();
    expect(await readApiAccessSettings(env.FEED_DB)).toEqual({
      enabled: true,
      publicDocsEnabled: true,
    });
  });

  it("applies the two availability switches to reference routes", async () => {
    await updateApiAccessSettings(env.FEED_DB, {
      enabled: true,
      publicDocsEnabled: false,
    });
    expect(await decideApiRequest(
      env.FEED_DB,
      request(`${API_BASE_PATH}llms-full.txt`),
      `${API_BASE_PATH}llms-full.txt`,
    )).toBe("not-found");
    await updateApiAccessSettings(env.FEED_DB, {
      enabled: true,
      publicDocsEnabled: true,
    });
    for (const pathname of [
      `${API_BASE_PATH}llms-full.txt`,
      "/api/llms-full.txt",
    ]) {
      expect(await decideApiRequest(
        env.FEED_DB,
        request(pathname),
        pathname,
      )).toBe("allow-reference");
    }
    const legacy = await legacyApiReferenceRedirect(
      env.FEED_DB,
      new URL(`${ORIGIN}/json/openapi.yaml`),
      `${API_BASE_PATH}openapi.yaml`,
    );
    expect(legacy.status).toBe(308);
    expect(legacy.headers.get("location")).toBe(
      `${ORIGIN}${API_BASE_PATH}openapi.yaml`,
    );
    await updateApiAccessSettings(env.FEED_DB, {
      enabled: false,
      publicDocsEnabled: true,
    });
    expect(await readApiAccessSettings(env.FEED_DB)).toEqual({
      enabled: false,
      publicDocsEnabled: false,
    });
    expect(await decideApiRequest(
      env.FEED_DB,
      request(`${API_BASE_PATH}llms-full.txt`),
      `${API_BASE_PATH}llms-full.txt`,
    )).toBe("not-found");
    expect((await legacyApiReferenceRedirect(
      env.FEED_DB,
      new URL(`${ORIGIN}/json/openapi.yaml`),
      `${API_BASE_PATH}openapi.yaml`,
    )).status).toBe(404);
  });

  it("recognizes only canonical and compatibility API route shapes", () => {
    expect(apiPathDetails(`${API_BASE_PATH}items/item-id/`)).toEqual({
      canonicalPath: `${API_BASE_PATH}items/item-id/`,
      kind: "integration",
      legacy: false,
    });
    // 公开搜索契约已随 ADR-0051 退役（`integrationSuffix` 的 `search/` 分支已移除），
    // canonical 与 legacy 的 `/search/` 都不再命中 → 均返回 null。见下方 `/api/search/` 断言。
    expect(apiPathDetails(`${API_BASE_PATH}items/validate/`)).toEqual({
      canonicalPath: `${API_BASE_PATH}items/validate/`,
      kind: "integration",
      legacy: false,
    });
    expect(apiPathDetails(`${API_BASE_PATH}pages/page-id/`)).toEqual({
      canonicalPath: `${API_BASE_PATH}pages/page-id/`,
      kind: "integration",
      legacy: false,
    });
    expect(apiPathDetails(`${API_BASE_PATH}site-files/file-id/publish/`))
      .toEqual({
        canonicalPath: `${API_BASE_PATH}site-files/file-id/publish/`,
        kind: "integration",
        legacy: false,
      });
    expect(apiPathDetails("/api/pages/page-id/")).toBeNull();
    expect(apiPathDetails("/api/search/")).toBeNull();
    expect(apiPathDetails("/api/items/item-id/")).toEqual({
      canonicalPath: `${API_BASE_PATH}items/item-id/`,
      kind: "integration",
      legacy: true,
    });
    expect(apiPathDetails(API_BASE_PATH)).toEqual({
      canonicalPath: API_BASE_PATH,
      kind: "reference",
      legacy: false,
    });
    expect(apiPathDetails("/api/v2/feed/")).toBeNull();
    expect(apiPathDetails(`${API_BASE_PATH}items/one/extra/`)).toBeNull();
    expect(apiPathDetails("/api/unknown/")).toBeNull();
    expect(apiPathDetails("/api/auth/session/")).toBeNull();
  });

  it("adds deprecation metadata only to recognized compatibility routes", () => {
    const legacyUrl = new URL(`${ORIGIN}/api/feed/?limit=3&order=asc`);
    const deprecated = addLegacyApiDeprecationHeaders(
      new Response("Unauthorized", {
        headers: {link: "</terms>; rel=license"},
        status: 401,
      }),
      legacyUrl,
      legacyUrl.pathname,
    );
    expect(deprecated.headers.get("deprecation")).toBe(
      LEGACY_API_DEPRECATION,
    );
    expect(deprecated.status).toBe(401);
    expect(deprecated.headers.get("link")).toContain(
      `<${ORIGIN}${API_BASE_PATH}feed/?limit=3&order=asc>; ` +
        'rel="successor-version"',
    );
    expect(deprecated.headers.get("link")).toContain("rel=license");
    expect(deprecated.headers.get("sunset")).toBeNull();

    const canonicalUrl = new URL(`${ORIGIN}${API_BASE_PATH}feed/`);
    const canonical = addLegacyApiDeprecationHeaders(
      new Response("ok"),
      canonicalUrl,
      canonicalUrl.pathname,
    );
    expect(canonical.headers.get("deprecation")).toBeNull();
  });
});

describe("API route version aliases", () => {
  it("exports the same integration handlers from compatibility routes", () => {
    expect(legacyChannel.PUT).toBe(versionedChannel.PUT);
    expect(legacyMedia.POST).toBe(versionedMedia.POST);
  });

  it("redirects compatibility API docs directly to their v1 paths", async () => {
    const routes: Array<[APIRoute, string, string]> = [
      [legacyApiDocs.GET, "/api/", API_BASE_PATH],
      [
        legacyOpenApiHtml.GET,
        "/api/openapi.html",
        `${API_BASE_PATH}openapi.html`,
      ],
      [
        legacyOpenApiJson.GET,
        "/api/openapi.json",
        `${API_BASE_PATH}openapi.json`,
      ],
      [
        legacyOpenApiYaml.GET,
        "/api/openapi.yaml",
        `${API_BASE_PATH}openapi.yaml`,
      ],
    ];

    for (const [handler, legacyPath, canonicalPath] of routes) {
      const response = await callRoute(
        handler,
        `${ORIGIN}${legacyPath}?download=1`,
      );
      expect(response.status).toBe(308);
      expect(response.headers.get("location")).toBe(
        `${ORIGIN}${canonicalPath}?download=1`,
      );
    }
  });
});
