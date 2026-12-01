import { defineConfig } from "vitest/config";
import { nestTypeScriptPlugin } from "./test/nest-tsc.plugin";

export default defineConfig({
  test: {
    globals: false,
    environment: "node",
    include: ["src/**/*.spec.ts"],
    exclude: ["node_modules", "dist", "test/**"],
    setupFiles: ["./test/setup.ts"],
  },
  plugins: [nestTypeScriptPlugin()],
});
