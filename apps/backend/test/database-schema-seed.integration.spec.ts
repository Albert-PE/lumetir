import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { and, count, eq, isNull } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configureApp } from "../src/app.factory";
import { AppModule } from "../src/app.module";
import { generateUuidV7 } from "../src/common/uuid";
import { APP_ENV } from "../src/config/env.module";
import type { AppEnv } from "../src/config/env.schema";
import { loadDotEnvIfPresent } from "../src/config/load-dotenv";
import { runMigrations } from "../src/database/migrate";
import {
  activitySessions,
  appAliases,
  appGroups,
  canonicalApps,
  type DatabaseSchema,
  devices,
  goals,
  schema,
  usageLimits,
  userIgnoredIdentifiers,
  users,
  userSettings,
} from "../src/database/schema";
import { runCatalogSeed } from "../src/database/seed";

function extractPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }
  const record = error as { code?: unknown; cause?: unknown };
  if (typeof record.code === "string") {
    return record.code;
  }
  if (record.cause && typeof record.cause === "object") {
    const cause = record.cause as { code?: unknown };
    if (typeof cause.code === "string") {
      return cause.code;
    }
  }
  return undefined;
}

async function expectPgErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  try {
    await promise;
    expect.unreachable(`Expected PostgreSQL error code ${expectedCode}, but query succeeded`);
  } catch (error) {
    expect(extractPgErrorCode(error)).toBe(expectedCode);
  }
}

describe("PostgreSQL 16+ schema, idempotent catalog seed, and /api/v1/health integration", () => {
  let databaseUrl: string;
  let pool: Pool;
  let db: NodePgDatabase<DatabaseSchema>;
  let app: INestApplication;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    loadDotEnvIfPresent();
    databaseUrl = process.env.DATABASE_URL ?? "";
    if (!databaseUrl) {
      throw new Error("DATABASE_URL must be set to run PostgreSQL integration tests");
    }

    await runMigrations(databaseUrl);

    pool = new Pool({ connectionString: databaseUrl });
    db = drizzle(pool, { schema });

    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          NODE_ENV: "test",
          DATABASE_URL: databaseUrl,
          JWT_ACCESS_SECRET: "integration-test-jwt-access-secret-value-0001",
          JWT_REFRESH_SECRET: "integration-test-jwt-refresh-secret-value-0001",
          CORS_ORIGIN: "http://localhost:5173",
          COOKIE_SECURE: "false",
          COOKIE_SAME_SITE: "lax",
        }),
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    const env = app.get<AppEnv>(APP_ENV);
    configureApp(app, env);
    await app.init();
  });

  afterAll(async () => {
    for (const userId of createdUserIds) {
      await db.delete(users).where(eq(users.id, userId));
    }
    if (app) {
      await app.close();
    }
    if (pool) {
      await pool.end();
    }
  });

  it("seeds canonical-apps.json idempotently without duplicating rows or rotating IDs", async () => {
    const firstRun = await runCatalogSeed(databaseUrl);
    expect(firstRun.groupsSeeded).toBe(8);
    expect(firstRun.appsSeeded).toBe(39);
    expect(firstRun.aliasesSeeded).toBe(92);

    const [devGroupBefore] = await db
      .select()
      .from(appGroups)
      .where(and(isNull(appGroups.userId), eq(appGroups.slug, "development")));
    const [vscodeBefore] = await db
      .select()
      .from(canonicalApps)
      .where(eq(canonicalApps.slug, "visual-studio-code"));

    expect(devGroupBefore).toBeDefined();
    expect(vscodeBefore).toBeDefined();

    const secondRun = await runCatalogSeed(databaseUrl);
    expect(secondRun).toEqual(firstRun);

    const [{ value: globalGroupsCount }] = await db
      .select({ value: count() })
      .from(appGroups)
      .where(isNull(appGroups.userId));
    const [{ value: appsCount }] = await db.select({ value: count() }).from(canonicalApps);
    const [{ value: aliasesCount }] = await db.select({ value: count() }).from(appAliases);

    expect(globalGroupsCount).toBe(8);
    expect(appsCount).toBe(39);
    expect(aliasesCount).toBe(92);

    const [devGroupAfter] = await db
      .select()
      .from(appGroups)
      .where(and(isNull(appGroups.userId), eq(appGroups.slug, "development")));
    const [vscodeAfter] = await db
      .select()
      .from(canonicalApps)
      .where(eq(canonicalApps.slug, "visual-studio-code"));

    expect(devGroupAfter.id).toBe(devGroupBefore.id);
    expect(vscodeAfter.id).toBe(vscodeBefore.id);
  });

  it("enforces PostgreSQL 16 generated columns, CHECK constraints, Arc Pattern XOR, and UNIQUE NULLS NOT DISTINCT", async () => {
    const userId = generateUuidV7();
    createdUserIds.push(userId);
    const deviceId = generateUuidV7();

    await db.insert(users).values({
      id: userId,
      email: `integration-${userId}@lumetir.local`,
      passwordHash: "argon2id-test-placeholder-hash",
    });

    await db.insert(userSettings).values({ userId });

    // 0. user_settings: week_start_day CHECK (0..6)
    await expectPgErrorCode(
      db.update(userSettings).set({ weekStartDay: 7 }).where(eq(userSettings.userId, userId)),
      "23514",
    );

    await db.insert(devices).values({
      id: deviceId,
      userId,
      name: "Workstation-Test",
      platform: "windows",
      apiTokenHash: `sha256-test-${deviceId}`,
    });

    const [devGroup] = await db
      .select()
      .from(appGroups)
      .where(and(isNull(appGroups.userId), eq(appGroups.slug, "development")));
    const [vscodeApp] = await db
      .select()
      .from(canonicalApps)
      .where(eq(canonicalApps.slug, "visual-studio-code"));

    // 1. activity_sessions: GENERATED ALWAYS duration_sec calculation
    const clientSessionId = generateUuidV7();
    const startedAt = new Date("2026-12-01T10:00:00.000Z");
    const endedAt = new Date("2026-12-01T10:25:00.000Z");

    const [insertedSession] = await db
      .insert(activitySessions)
      .values({
        id: generateUuidV7(),
        userId,
        deviceId,
        clientSessionId,
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        windowTitle: null,
        startedAt,
        endedAt,
      })
      .returning();

    expect(insertedSession.durationSec).toBe(1500);

    // 2. activity_sessions: CHECK (ended_at > started_at)
    await expectPgErrorCode(
      db.insert(activitySessions).values({
        id: generateUuidV7(),
        userId,
        deviceId,
        clientSessionId: generateUuidV7(),
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        startedAt,
        endedAt: startedAt,
      }),
      "23514",
    );

    // 3. activity_sessions: UNIQUE (device_id, client_session_id)
    await expectPgErrorCode(
      db.insert(activitySessions).values({
        id: generateUuidV7(),
        userId,
        deviceId,
        clientSessionId,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        startedAt,
        endedAt,
      }),
      "23505",
    );

    // 4. user_ignored_identifiers: UNIQUE NULLS NOT DISTINCT when device_id IS NULL
    await db.insert(userIgnoredIdentifiers).values({
      id: generateUuidV7(),
      userId,
      deviceId: null,
      sourceType: "web_domain",
      rawIdentifier: "example.com",
    });

    await expectPgErrorCode(
      db.insert(userIgnoredIdentifiers).values({
        id: generateUuidV7(),
        userId,
        deviceId: null,
        sourceType: "web_domain",
        rawIdentifier: "example.com",
      }),
      "23505",
    );

    // Same identifier scoped to a specific device_id MUST be allowed
    await expect(
      db.insert(userIgnoredIdentifiers).values({
        id: generateUuidV7(),
        userId,
        deviceId,
        sourceType: "web_domain",
        rawIdentifier: "example.com",
      }),
    ).resolves.toBeDefined();

    // 5. goals: Arc Pattern XOR CHECK (zero targets & dual targets rejected)
    await expectPgErrorCode(
      db.insert(goals).values({
        id: generateUuidV7(),
        userId,
        goalSeriesId: generateUuidV7(),
        periodType: "daily",
        targetSec: 3600,
        effectiveFrom: "2026-12-01",
      }),
      "23514",
    );

    await expectPgErrorCode(
      db.insert(goals).values({
        id: generateUuidV7(),
        userId,
        goalSeriesId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        appGroupId: devGroup.id,
        periodType: "daily",
        targetSec: 3600,
        effectiveFrom: "2026-12-01",
      }),
      "23514",
    );

    // Valid active global goal succeeds, second active global goal for same target fails partial UNIQUE NULLS NOT DISTINCT
    await db.insert(goals).values({
      id: generateUuidV7(),
      userId,
      deviceId: null,
      goalSeriesId: generateUuidV7(),
      appGroupId: devGroup.id,
      periodType: "daily",
      targetSec: 7200,
      effectiveFrom: "2026-12-01",
    });

    await expectPgErrorCode(
      db.insert(goals).values({
        id: generateUuidV7(),
        userId,
        deviceId: null,
        goalSeriesId: generateUuidV7(),
        appGroupId: devGroup.id,
        periodType: "daily",
        targetSec: 3600,
        effectiveFrom: "2026-12-02",
      }),
      "23505",
    );

    // 6. usage_limits: Arc Pattern XOR CHECK + UNIQUE NULLS NOT DISTINCT
    await expectPgErrorCode(
      db.insert(usageLimits).values({
        id: generateUuidV7(),
        userId,
        appGroupId: devGroup.id,
        rawSourceType: "web_domain",
        rawIdentifier: "youtube.com",
        dailyLimitSec: 1800,
      }),
      "23514",
    );

    const [insertedLimit] = await db
      .insert(usageLimits)
      .values({
        id: generateUuidV7(),
        userId,
        deviceId: null,
        rawSourceType: "web_domain",
        rawIdentifier: "youtube.com",
        dailyLimitSec: 1800,
        reminderIntervalSec: 300,
      })
      .returning();

    expect(insertedLimit.enabled).toBe(true);

    await expectPgErrorCode(
      db.insert(usageLimits).values({
        id: generateUuidV7(),
        userId,
        deviceId: null,
        rawSourceType: "web_domain",
        rawIdentifier: "youtube.com",
        dailyLimitSec: 900,
      }),
      "23505",
    );
  });

  it("responds HTTP 200 on GET /api/v1/health with database status up", async () => {
    const response = await request(app.getHttpServer()).get("/api/v1/health").expect(200);

    expect(response.body).toMatchObject({
      status: "ok",
      database: "up",
    });
    expect(typeof response.body.timestamp).toBe("string");
    expect(Date.parse(response.body.timestamp as string)).not.toBeNaN();
  });
});
