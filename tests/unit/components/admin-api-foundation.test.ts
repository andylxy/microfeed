import {describe, expect, it} from "vitest";

import {ADMIN_API_PAGES, adminApiPageUrl} from "@/shared/AdminApiNavigation";
import {isMenuIconName} from "@/shared/MenuIconNames";

// ADR-0075 下线了 API Key 直连通道与 API 设置页，API 分区只剩 explorer 文档页。
// 这里守住仍然成立的导航不变式：子页清单是菜单的唯一来源，文案走 i18n 键，
// 图标名必须在共享清单里登记（否则渲染静默回退 ListIcon），子项 URL 带实际
// admin 路径（漏传会静默回退默认 "admin"，自定义 MICROFEED_ADMIN_PATH 的部署里点子项即 404）。
describe("API explorer navigation", () => {
  it("keeps the explorer page as the single API navigation entry", () => {
    expect(ADMIN_API_PAGES.map(({id}) => id)).toEqual(["explorer"]);
    expect(ADMIN_API_PAGES.map(({path}) => path)).toEqual(["api/explorer"]);

    for (const page of ADMIN_API_PAGES) {
      expect(page.nameKey.startsWith("api.")).toBe(true);
      expect(isMenuIconName(page.icon)).toBe(true);
    }
  });

  it("builds the explorer URL with the actual admin path", () => {
    expect(adminApiPageUrl(ADMIN_API_PAGES[0], "console")).toBe(
      "/console/api/explorer/",
    );
  });
});
