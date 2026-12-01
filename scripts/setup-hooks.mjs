import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const isTruthyEnv = (value) => {
  if (!value) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false";
};

if (isTruthyEnv(process.env.CI)) {
  process.exit(0);
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");

if (!existsSync(resolve(rootDir, ".git"))) {
  process.exit(0);
}

if (!existsSync(resolve(rootDir, "node_modules", "lefthook"))) {
  console.warn("Skipping lefthook install because dependencies are not installed yet.");
  process.exit(0);
}

const isWindows = process.platform === "win32";
const result = spawnSync(isWindows ? "pnpm.cmd" : "pnpm", ["exec", "lefthook", "install"], {
  cwd: rootDir,
  stdio: "inherit",
  shell: isWindows,
});

if (result.error) {
  console.error("Failed to install git hooks via lefthook:", result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 0);
