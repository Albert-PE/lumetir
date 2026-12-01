import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Loads key=value pairs from local `.env` files if present without overriding
 * variables already supplied by the process environment.
 */
export function loadDotEnvIfPresent(targetEnv: NodeJS.ProcessEnv = process.env): void {
  const candidates = [
    resolve(process.cwd(), ".env"),
    resolve(__dirname, "..", "..", ".env"),
    resolve(__dirname, "..", "..", "..", "..", ".env"),
  ];

  const visited = new Set<string>();
  for (const candidate of candidates) {
    if (visited.has(candidate) || !existsSync(candidate)) {
      continue;
    }
    visited.add(candidate);

    const content = readFileSync(candidate, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) {
        continue;
      }

      const eqIndex = line.indexOf("=");
      if (eqIndex <= 0) {
        continue;
      }

      const key = line.slice(0, eqIndex).trim();
      if (!key || targetEnv[key] !== undefined) {
        continue;
      }

      let value = line.slice(eqIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }

      targetEnv[key] = value;
    }
  }
}
