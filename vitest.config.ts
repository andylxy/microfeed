import {fileURLToPath} from "node:url";

import {defineConfig} from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    // Date and Intl formatting follow the machine timezone, and several
    // assertions spell out a formatted timestamp. Pinning it keeps the suite
    // identical on a developer box in UTC+8 and on CI.
    env: {TZ: "UTC"},
    exclude: ["tests/worker/**", "node_modules/**", "dist/**"],
    // CLI 与主题类测试会创建临时目录并替身子进程；文件级并行时它们争抢
    // 同一份临时状态，afterEach 清理阶段会崩出 STACK_TRACE_ERROR。串行执行
    // 时这些用例全绿，固在此关闭文件级并行。
    fileParallelism: false,
    globals: true,
    include: ["tests/unit/**/*.test.ts"],
    setupFiles: ["tests/unit/i18n-setup.ts"],
  },
});
