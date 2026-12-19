import path from "node:path";
import { defineConfig } from "vitest/config";

// 主干只依赖插件接口契约：仓库内不含任何具体插件。
// 插件发现走配置路径（plugins.paths），发现层测试只用临时目录里的假插件。
export default defineConfig({
  resolve: {
    alias: {
      "@dashbear/plugin-sdk": path.resolve("packages/plugin-sdk/src/index.ts"),
    },
  },
  test: {
    testTimeout: 20_000,
    include: ["tests/**/*.test.ts"],
    exclude: [
      "dist/**",
      "node_modules/**",
      "runs/**",
    ],
  },
});
