import {env} from "cloudflare:workers";

import {publicSiteFileResponse} from "@/server/site-files/public";

export async function sitemapResponse(request: Request): Promise<Response> {
  return publicSiteFileResponse(env, request, "sitemap.xml");
}
