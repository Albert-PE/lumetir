import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";
import addFormats from "ajv-formats";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");
const schemaPath = resolve(rootDir, "data", "canonical-apps.schema.json");
const catalogPath = resolve(rootDir, "data", "canonical-apps.json");

const WEB_DOMAIN_REGEX = /^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/;

const loadJson = (filePath) => {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    console.error(`Failed to parse JSON file ${filePath}: ${error.message}`);
    process.exit(1);
  }
};

const schema = loadJson(schemaPath);
const catalog = loadJson(catalogPath);

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);

const validateSchema = ajv.compile(schema);
const errors = [];

if (!validateSchema(catalog)) {
  for (const err of validateSchema.errors ?? []) {
    const location = err.instancePath || "/";
    errors.push(`Schema error at ${location}: ${err.message}`);
  }
}

const groupSlugs = new Set();
for (const group of catalog.groups ?? []) {
  if (groupSlugs.has(group.slug)) {
    errors.push(`Duplicate group slug: "${group.slug}"`);
  }
  groupSlugs.add(group.slug);
}

const appSlugs = new Set();
const seenAliases = new Map();
let totalAliases = 0;

for (const app of catalog.apps ?? []) {
  if (appSlugs.has(app.slug)) {
    errors.push(`Duplicate app slug: "${app.slug}"`);
  }
  appSlugs.add(app.slug);

  if (!groupSlugs.has(app.default_group_slug)) {
    errors.push(
      `App "${app.slug}" references unknown default_group_slug "${app.default_group_slug}"`,
    );
  }

  for (const alias of app.aliases ?? []) {
    totalAliases += 1;
    const raw = alias.raw_identifier;

    if (raw !== raw.trim()) {
      errors.push(
        `App "${app.slug}" alias (${alias.source_type}) has leading/trailing whitespace: "${raw}"`,
      );
    }

    if (alias.source_type === "web_domain") {
      if (
        raw !== raw.toLowerCase() ||
        /\s/.test(raw) ||
        raw.includes("://") ||
        raw.includes("/") ||
        raw.includes("?") ||
        raw.includes("#") ||
        raw.includes(":") ||
        !WEB_DOMAIN_REGEX.test(raw)
      ) {
        errors.push(
          `App "${app.slug}" has invalid web_domain "${raw}" (must be a clean lowercase hostname without scheme, port, path, or whitespace)`,
        );
      }
    }

    const dedupeKey = `${alias.source_type}::${raw.toLowerCase()}`;
    if (seenAliases.has(dedupeKey)) {
      errors.push(
        `Duplicate alias (${alias.source_type}: "${raw}") in "${app.slug}" — already declared in "${seenAliases.get(dedupeKey)}"`,
      );
    } else {
      seenAliases.set(dedupeKey, app.slug);
    }
  }
}

if (errors.length > 0) {
  console.error(`Catalog validation failed with ${errors.length} error(s):`);
  for (const message of errors) {
    console.error(`  - ${message}`);
  }
  process.exit(1);
}

console.log(
  `Catalog validation passed: ${groupSlugs.size} groups, ${appSlugs.size} apps, ${totalAliases} aliases (v${catalog.version}).`,
);
