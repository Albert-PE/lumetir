import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { CatalogSeedService, type CatalogSeedResult } from "../catalog/catalog-seed.service";
import { loadDotEnvIfPresent } from "../config/load-dotenv";
import { schema } from "./schema";

export async function runCatalogSeed(
  databaseUrl: string,
  catalogPath?: string,
): Promise<CatalogSeedResult> {
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const db = drizzle(pool, { schema });
    const seedService = new CatalogSeedService(db);
    return await seedService.seedFromFile(catalogPath);
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to seed the canonical app catalog");
  }

  const summary = await runCatalogSeed(databaseUrl);
  console.log(
    `Catalog seed completed (v${summary.version}): ${summary.groupsSeeded} groups, ${summary.appsSeeded} apps, ${summary.aliasesSeeded} aliases.`,
  );
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Catalog seed failed: ${message}`);
    process.exit(1);
  });
}
