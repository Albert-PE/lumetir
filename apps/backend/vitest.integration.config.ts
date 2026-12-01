import { defineConfig } from "vitest/config";
import { nestTypeScriptPlugin } from "./test/nest-tsc.plugin";

export default defineConfig({
  test: {
    globals: false,
    environment: "node",
    include: ["test/**/*.integration.spec.ts"],
    setupFiles: ["./test/setup.ts"],
    testTimeout: 30000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
  plugins: [nestTypeScriptPlugin()],
});
