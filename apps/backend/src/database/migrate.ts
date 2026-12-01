import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { loadDotEnvIfPresent } from "../config/load-dotenv";
import { schema } from "./schema";

export function resolveMigrationsFolder(): string {
  return resolve(__dirname, "..", "..", "drizzle");
}

export async function runMigrations(
  databaseUrl: string,
  migrationsFolder: string = resolveMigrationsFolder(),
): Promise<void> {
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run database migrations");
  }

  await runMigrations(databaseUrl);
  console.log("Database migrations applied successfully.");
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Migration failed: ${message}`);
    process.exit(1);
  });
}
