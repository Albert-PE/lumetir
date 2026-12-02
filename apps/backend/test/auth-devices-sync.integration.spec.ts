import { gzipSync } from "node:zlib";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configureApp } from "../src/app.factory";
import { AppModule } from "../src/app.module";
import { REFRESH_COOKIE_NAME } from "../src/auth/auth.constants";
import { generateUuidV7 } from "../src/common/uuid";
import { APP_ENV } from "../src/config/env.module";
import type { AppEnv } from "../src/config/env.schema";
import { loadDotEnvIfPresent } from "../src/config/load-dotenv";
import { runMigrations } from "../src/database/migrate";
import {
  activitySessions,
  appGroups,
  canonicalApps,
  type DatabaseSchema,
  limitAlertEvents,
  schema,
  usageLimits,
  userAppGroupOverrides,
  userIgnoredIdentifiers,
  users,
  userSettings,
} from "../src/database/schema";
import { runCatalogSeed } from "../src/database/seed";

function extractCookieHeader(
  setCookieHeader: string | string[] | undefined,
  cookieName: string,
): { cookiePair: string; rawHeader: string } | null {
  const headers = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : typeof setCookieHeader === "string"
      ? [setCookieHeader]
      : [];

  for (const header of headers) {
    if (header.startsWith(`${cookieName}=`)) {
      const cookiePair = header.split(";")[0];
      return { cookiePair, rawHeader: header };
    }
  }

  return null;
}

describe("Auth, Devices, and Bidirectional Sync (/api/v1) PostgreSQL integration", () => {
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
    await runCatalogSeed(databaseUrl);

    pool = new Pool({ connectionString: databaseUrl });
    db = drizzle(pool, { schema });

    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          NODE_ENV: "test",
          DATABASE_URL: databaseUrl,
          JWT_ACCESS_SECRET: "auth-devices-sync-integration-access-secret-0001",
          JWT_ACCESS_TTL: "15m",
          JWT_REFRESH_SECRET: "auth-devices-sync-integration-refresh-secret-0001",
          JWT_REFRESH_TTL: "30d",
          CORS_ORIGIN: "http://localhost:5173",
          COOKIE_SECURE: "false",
          COOKIE_SAME_SITE: "lax",
          THROTTLE_TTL_MS: "60000",
          THROTTLE_LIMIT: "120",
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

  it("handles full auth lifecycle including HttpOnly refresh rotation, reuse family revocation, and logout", async () => {
    const uniqueSuffix = generateUuidV7();
    const rawEmail = `  Auth-Test-${uniqueSuffix}@Lumetir.local  `;
    const normalizedEmail = `auth-test-${uniqueSuffix}@lumetir.local`;
    const password = "strong-integration-password-2026";

    // 1. Register -> 201 + HttpOnly cookie + JWT + default user_settings
    const registerRes = await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({ email: rawEmail, password })
      .expect(201);

    expect(registerRes.body.access_token).toBeTypeOf("string");
    expect(registerRes.body.expires_in_sec).toBe(900);
    expect(registerRes.body.user.email).toBe(normalizedEmail);
    expect(registerRes.body.user.id).toBeTypeOf("string");
    expect(registerRes.body.user.created_at).toBeTypeOf("string");

    const userId = registerRes.body.user.id as string;
    createdUserIds.push(userId);

    const registerCookie = extractCookieHeader(
      registerRes.headers["set-cookie"],
      REFRESH_COOKIE_NAME,
    );
    expect(registerCookie).not.toBeNull();
    expect(registerCookie?.rawHeader).toContain("HttpOnly");
    expect(registerCookie?.rawHeader).toContain("Path=/api/v1/auth");
    expect(registerCookie?.rawHeader).toContain("SameSite=Lax");

    const [settingsRow] = await db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId));
    expect(settingsRow).toBeDefined();
    expect(settingsRow.captureWindowTitles).toBe(false);
    expect(settingsRow.configVersion).toBe(1);
    expect(settingsRow.afkThresholdSec).toBe(300);

    // 2. Duplicate email -> 409 Conflict
    await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({ email: normalizedEmail.toUpperCase(), password })
      .expect(409);

    // 3. Unknown extra property -> 400 Bad Request (mass-assignment defense)
    await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({ email: `other-${uniqueSuffix}@lumetir.local`, password, isAdmin: true })
      .expect(400);

    // 4. GET /api/v1/auth/me with Bearer token -> 200; without token -> 401
    const meRes = await request(app.getHttpServer())
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${registerRes.body.access_token as string}`)
      .expect(200);
    expect(meRes.body).toEqual({
      id: userId,
      email: normalizedEmail,
      created_at: registerRes.body.user.created_at,
    });

    await request(app.getHttpServer()).get("/api/v1/auth/me").expect(401);

    // 5. Login valid -> 200; wrong password & unknown email -> 401
    const loginRes = await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email: normalizedEmail, password })
      .expect(200);
    expect(loginRes.body.access_token).toBeTypeOf("string");

    const loginCookie1 = extractCookieHeader(loginRes.headers["set-cookie"], REFRESH_COOKIE_NAME);
    expect(loginCookie1).not.toBeNull();

    await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email: normalizedEmail, password: "wrong-integration-password-2026" })
      .expect(401);

    await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email: `missing-${uniqueSuffix}@lumetir.local`, password })
      .expect(401);

    // 6. Refresh rotates RT1 -> RT2; replaying RT1 triggers 401 AND revokes RT2's entire family
    const refreshRes = await request(app.getHttpServer())
      .post("/api/v1/auth/refresh")
      .set("Cookie", [loginCookie1!.cookiePair])
      .expect(200);
    expect(refreshRes.body.access_token).toBeTypeOf("string");

    const loginCookie2 = extractCookieHeader(refreshRes.headers["set-cookie"], REFRESH_COOKIE_NAME);
    expect(loginCookie2).not.toBeNull();
    expect(loginCookie2!.cookiePair).not.toBe(loginCookie1!.cookiePair);

    // Replay old rotated token RT1 -> 401 + family revoked
    await request(app.getHttpServer())
      .post("/api/v1/auth/refresh")
      .set("Cookie", [loginCookie1!.cookiePair])
      .expect(401);

    // Newer rotated token RT2 in the same family MUST now also be rejected with 401
    await request(app.getHttpServer())
      .post("/api/v1/auth/refresh")
      .set("Cookie", [loginCookie2!.cookiePair])
      .expect(401);

    // 7. Logout revokes active refresh cookie and clears it; subsequent refresh -> 401
    const logoutSessionRes = await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email: normalizedEmail, password })
      .expect(200);
    const logoutCookie = extractCookieHeader(
      logoutSessionRes.headers["set-cookie"],
      REFRESH_COOKIE_NAME,
    );
    expect(logoutCookie).not.toBeNull();

    const logoutRes = await request(app.getHttpServer())
      .post("/api/v1/auth/logout")
      .set("Cookie", [logoutCookie!.cookiePair])
      .expect(204);
    const clearedCookie = extractCookieHeader(logoutRes.headers["set-cookie"], REFRESH_COOKIE_NAME);
    expect(clearedCookie).not.toBeNull();
    expect(clearedCookie!.cookiePair).toBe(`${REFRESH_COOKIE_NAME}=`);

    await request(app.getHttpServer())
      .post("/api/v1/auth/refresh")
      .set("Cookie", [logoutCookie!.cookiePair])
      .expect(401);
  });

  it("enforces devices CRUD, config_version bumps on AFK overrides, cross-user isolation, and immediate revocation", async () => {
    const suffix = generateUuidV7();
    const userARes = await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({
        email: `devices-a-${suffix}@lumetir.local`,
        password: "strong-device-password-A-2026",
      })
      .expect(201);
    const userAId = userARes.body.user.id as string;
    const userAToken = userARes.body.access_token as string;
    createdUserIds.push(userAId);

    const userBRes = await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({
        email: `devices-b-${suffix}@lumetir.local`,
        password: "strong-device-password-B-2026",
      })
      .expect(201);
    const userBId = userBRes.body.user.id as string;
    const userBToken = userBRes.body.access_token as string;
    createdUserIds.push(userBId);

    // Create device -> returns { device, api_token } once
    const createRes = await request(app.getHttpServer())
      .post("/api/v1/devices")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ name: "Workstation-Win11", platform: "windows" })
      .expect(201);

    expect(createRes.body.api_token).toMatch(/^lmt_dev_[0-9a-f]{64}$/);
    expect(createRes.body.device).toMatchObject({
      name: "Workstation-Win11",
      platform: "windows",
      afk_threshold_sec: null,
      revoked_at: null,
      last_sync_at: null,
    });
    expect(createRes.body.device.api_token_hash).toBeUndefined();

    const deviceId = createRes.body.device.id as string;
    const deviceToken = createRes.body.api_token as string;

    // GET /api/v1/devices lists owned devices without any token or hash
    const listRes = await request(app.getHttpServer())
      .get("/api/v1/devices")
      .set("Authorization", `Bearer ${userAToken}`)
      .expect(200);
    expect(listRes.body).toHaveLength(1);
    expect(listRes.body[0].id).toBe(deviceId);
    expect(listRes.body[0].api_token).toBeUndefined();
    expect(listRes.body[0].api_token_hash).toBeUndefined();

    // PATCH updates afk_threshold_sec and bumps user_settings.config_version
    const patchRes = await request(app.getHttpServer())
      .patch(`/api/v1/devices/${deviceId}`)
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ name: "Workstation-Primary", afk_threshold_sec: 180 })
      .expect(200);
    expect(patchRes.body.name).toBe("Workstation-Primary");
    expect(patchRes.body.afk_threshold_sec).toBe(180);

    const [settingsAfterPatch] = await db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userAId));
    expect(settingsAfterPatch.configVersion).toBe(2);

    // Cross-user PATCH and DELETE must return 404
    await request(app.getHttpServer())
      .patch(`/api/v1/devices/${deviceId}`)
      .set("Authorization", `Bearer ${userBToken}`)
      .send({ name: "Hijacked-Name" })
      .expect(404);

    await request(app.getHttpServer())
      .delete(`/api/v1/devices/${deviceId}`)
      .set("Authorization", `Bearer ${userBToken}`)
      .expect(404);

    // Active device token works on /api/v1/sync before revocation
    await request(app.getHttpServer())
      .post("/api/v1/sync")
      .set("Authorization", `Bearer ${deviceToken}`)
      .send({ config_version: 2, sessions: [], limit_alerts: [] })
      .expect(200);

    // DELETE revokes device immediately -> subsequent /api/v1/sync returns 401
    await request(app.getHttpServer())
      .delete(`/api/v1/devices/${deviceId}`)
      .set("Authorization", `Bearer ${userAToken}`)
      .expect(204);

    await request(app.getHttpServer())
      .post("/api/v1/sync")
      .set("Authorization", `Bearer ${deviceToken}`)
      .send({ config_version: 2, sessions: [], limit_alerts: [] })
      .expect(401);
  });

  it("handles gzipped /api/v1/sync with alias resolution, window_title privacy, idempotency, tenant checks, config_snapshot, and tstzmultirange cross-device usage", async () => {
    const suffix = generateUuidV7();

    const userRes = await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({
        email: `sync-owner-${suffix}@lumetir.local`,
        password: "strong-sync-owner-password-2026",
      })
      .expect(201);
    const userId = userRes.body.user.id as string;
    const accessToken = userRes.body.access_token as string;
    createdUserIds.push(userId);

    const otherUserRes = await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({
        email: `sync-other-${suffix}@lumetir.local`,
        password: "strong-sync-other-password-2026",
      })
      .expect(201);
    const otherUserId = otherUserRes.body.user.id as string;
    createdUserIds.push(otherUserId);

    // Register 3 devices for the owner (DeviceA syncs; DeviceB & DeviceC provide overlapping other-device sessions)
    const devARes = await request(app.getHttpServer())
      .post("/api/v1/devices")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ name: "Device-A", platform: "windows", afk_threshold_sec: 240 })
      .expect(201);
    const deviceAId = devARes.body.device.id as string;
    const deviceAToken = devARes.body.api_token as string;

    const devBRes = await request(app.getHttpServer())
      .post("/api/v1/devices")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ name: "Device-B", platform: "windows" })
      .expect(201);
    const deviceBId = devBRes.body.device.id as string;

    const devCRes = await request(app.getHttpServer())
      .post("/api/v1/devices")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ name: "Device-C", platform: "android" })
      .expect(201);
    const deviceCId = devCRes.body.device.id as string;

    // Fetch seeded canonical app (VS Code) and seeded groups (media, social)
    const [vscodeApp] = await db
      .select()
      .from(canonicalApps)
      .where(eq(canonicalApps.slug, "visual-studio-code"));
    const [mediaGroup] = await db
      .select()
      .from(appGroups)
      .where(and(isNull(appGroups.userId), eq(appGroups.slug, "media")));
    expect(vscodeApp).toBeDefined();
    expect(mediaGroup).toBeDefined();

    // Seed rules for owner:
    // - Ignored global domain "ignored-media.example"
    // - Shared usage limit on media group (device_id IS NULL)
    // - Raw override putting "custom-stream.local" AND "ignored-media.example" into media group
    // - Foreign user's usage limit (for cross-tenant rejection check)
    await db.insert(userIgnoredIdentifiers).values({
      id: generateUuidV7(),
      userId,
      deviceId: null,
      sourceType: "web_domain",
      rawIdentifier: "ignored-media.example",
    });

    await db.insert(userAppGroupOverrides).values([
      {
        id: generateUuidV7(),
        userId,
        deviceId: null,
        rawSourceType: "web_domain",
        rawIdentifier: "custom-stream.local",
        appGroupId: mediaGroup.id,
      },
      {
        id: generateUuidV7(),
        userId,
        deviceId: null,
        rawSourceType: "web_domain",
        rawIdentifier: "ignored-media.example",
        appGroupId: mediaGroup.id,
      },
    ]);

    const ownerLimitId = generateUuidV7();
    await db.insert(usageLimits).values({
      id: ownerLimitId,
      userId,
      deviceId: null,
      appGroupId: mediaGroup.id,
      dailyLimitSec: 3600,
      reminderIntervalSec: 600,
      enabled: true,
    });

    const foreignLimitId = generateUuidV7();
    await db.insert(usageLimits).values({
      id: foreignLimitId,
      userId: otherUserId,
      deviceId: null,
      rawSourceType: "web_domain",
      rawIdentifier: "youtube.com",
      dailyLimitSec: 1800,
      enabled: true,
    });

    // Anchor timestamps strictly to today's UTC day boundaries
    const now = new Date();
    const utcDayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const atOffsetSec = (offsetSec: number) => new Date(utcDayStartMs + offsetSec * 1000);

    // Seed cross-device sessions for mediaGroup:
    // 1. DeviceB: [00:10:00, 00:40:00) -> 1800s (custom-stream.local, overridden to mediaGroup)
    // 2. DeviceC: [00:25:00, 00:55:00) -> 1800s (overlaps DeviceB by 900s -> union = [00:10, 00:55) = 2700s!)
    // 3. DeviceB midnight-crossing session: [yesterday 23:45:00, today 00:05:00) -> clipped to [00:00, 00:05) = 300s!
    // 4. DeviceB ignored session: [02:00:00, 02:30:00) on "ignored-media.example" -> MUST be excluded (0s)!
    // 5. DeviceA (current syncing device) session: [03:00:00, 03:20:00) -> MUST be excluded (0s)!
    // Expected total for ownerLimitId in other_devices_today_usage = 2700 + 300 = 3000s!
    await db.insert(activitySessions).values([
      {
        id: generateUuidV7(),
        userId,
        deviceId: deviceBId,
        clientSessionId: generateUuidV7(),
        sourceType: "web_domain",
        rawIdentifier: "custom-stream.local",
        startedAt: atOffsetSec(600),
        endedAt: atOffsetSec(2400),
      },
      {
        id: generateUuidV7(),
        userId,
        deviceId: deviceCId,
        clientSessionId: generateUuidV7(),
        sourceType: "web_domain",
        rawIdentifier: "custom-stream.local",
        startedAt: atOffsetSec(1500),
        endedAt: atOffsetSec(3300),
      },
      {
        id: generateUuidV7(),
        userId,
        deviceId: deviceBId,
        clientSessionId: generateUuidV7(),
        sourceType: "web_domain",
        rawIdentifier: "custom-stream.local",
        startedAt: atOffsetSec(-900),
        endedAt: atOffsetSec(300),
      },
      {
        id: generateUuidV7(),
        userId,
        deviceId: deviceBId,
        clientSessionId: generateUuidV7(),
        sourceType: "web_domain",
        rawIdentifier: "ignored-media.example",
        startedAt: atOffsetSec(7200),
        endedAt: atOffsetSec(9000),
      },
      {
        id: generateUuidV7(),
        userId,
        deviceId: deviceAId,
        clientSessionId: generateUuidV7(),
        sourceType: "web_domain",
        rawIdentifier: "custom-stream.local",
        startedAt: atOffsetSec(10800),
        endedAt: atOffsetSec(12000),
      },
    ]);

    // 1. Gzip-compressed sync with config_version = 0 (capture_window_titles = false)
    const clientSessionId = generateUuidV7();
    const clientEventId = generateUuidV7();
    const gzippedPayload = gzipSync(
      Buffer.from(
        JSON.stringify({
          config_version: 0,
          sessions: [
            {
              client_session_id: clientSessionId,
              source_type: "desktop_app",
              raw_identifier: "Code.exe",
              window_title: "Top-Secret-Document.ts - VS Code",
              started_at: atOffsetSec(14400).toISOString(),
              ended_at: atOffsetSec(15000).toISOString(),
            },
          ],
          limit_alerts: [
            {
              client_event_id: clientEventId,
              limit_id: ownerLimitId,
              event_type: "threshold_reached",
              triggered_at: atOffsetSec(15000).toISOString(),
              accumulated_sec: 3600,
            },
          ],
        }),
        "utf8",
      ),
    );

    const firstSyncRes = await request(app.getHttpServer())
      .post("/api/v1/sync")
      .set("Authorization", `Bearer ${deviceAToken}`)
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "gzip")
      .serialize((body: unknown) => body as string)
      .send(gzippedPayload)
      .expect(200);

    expect(firstSyncRes.body.accepted_sessions).toBe(1);
    expect(firstSyncRes.body.accepted_limit_alerts).toBe(1);
    expect(firstSyncRes.body.config_version).toBe(1);
    expect(firstSyncRes.body.server_time).toBeTypeOf("string");

    // Verify config_snapshot contents
    expect(firstSyncRes.body.config_snapshot).not.toBeNull();
    expect(firstSyncRes.body.config_snapshot.effective_afk_threshold_sec).toBe(240);
    expect(firstSyncRes.body.config_snapshot.capture_window_titles).toBe(false);
    expect(firstSyncRes.body.config_snapshot.ignored_identifiers).toContainEqual({
      source_type: "web_domain",
      raw_identifier: "ignored-media.example",
    });

    const groupLimitSnapshot = (
      firstSyncRes.body.config_snapshot.active_limits as Array<{
        limit_id: string;
        label: string;
        daily_limit_sec: number;
        reminder_interval_sec: number | null;
        matched_identifiers: Array<{ source_type: string; raw_identifier: string }>;
      }>
    ).find((item) => item.limit_id === ownerLimitId);
    expect(groupLimitSnapshot).toBeDefined();
    expect(groupLimitSnapshot?.label).toBe(mediaGroup.name);
    expect(groupLimitSnapshot?.matched_identifiers).toContainEqual({
      source_type: "web_domain",
      raw_identifier: "custom-stream.local",
    });

    // Verify tstzmultirange cross-device usage = 2700 (union of B+C) + 300 (clipped midnight) = 3000s
    expect(firstSyncRes.body.other_devices_today_usage).toEqual([
      {
        limit_id: ownerLimitId,
        accumulated_sec: 3000,
      },
    ]);

    // Verify alias resolution + stripped window_title in PostgreSQL
    const [storedSession1] = await db
      .select()
      .from(activitySessions)
      .where(
        and(
          eq(activitySessions.deviceId, deviceAId),
          eq(activitySessions.clientSessionId, clientSessionId),
        ),
      );
    expect(storedSession1).toBeDefined();
    expect(storedSession1.canonicalAppId).toBe(vscodeApp.id);
    expect(storedSession1.windowTitle).toBeNull();
    expect(storedSession1.durationSec).toBe(600);

    // 2. Enable capture_window_titles = true, then retry same client_session_id with later ended_at
    //    and same client_event_id -> idempotent upsert, config_snapshot omitted when versions match!
    await db
      .update(userSettings)
      .set({ captureWindowTitles: true })
      .where(eq(userSettings.userId, userId));

    const secondSyncRes = await request(app.getHttpServer())
      .post("/api/v1/sync")
      .set("Authorization", `Bearer ${deviceAToken}`)
      .send({
        config_version: 1,
        sessions: [
          {
            client_session_id: clientSessionId,
            source_type: "desktop_app",
            raw_identifier: "code.exe",
            window_title: "Visible-Title.ts - VS Code",
            started_at: atOffsetSec(14400).toISOString(),
            ended_at: atOffsetSec(15600).toISOString(),
          },
        ],
        limit_alerts: [
          {
            client_event_id: clientEventId,
            limit_id: ownerLimitId,
            event_type: "threshold_reached",
            triggered_at: atOffsetSec(15000).toISOString(),
            accumulated_sec: 3600,
          },
        ],
      })
      .expect(200);

    expect(secondSyncRes.body.config_snapshot).toBeNull();

    const matchingSessions = await db
      .select()
      .from(activitySessions)
      .where(
        and(
          eq(activitySessions.deviceId, deviceAId),
          eq(activitySessions.clientSessionId, clientSessionId),
        ),
      );
    expect(matchingSessions).toHaveLength(1);
    expect(matchingSessions[0].id).toBe(storedSession1.id);
    expect(matchingSessions[0].durationSec).toBe(1200);
    expect(matchingSessions[0].windowTitle).toBe("Visible-Title.ts - VS Code");

    const matchingAlerts = await db
      .select()
      .from(limitAlertEvents)
      .where(
        and(
          eq(limitAlertEvents.deviceId, deviceAId),
          eq(limitAlertEvents.clientEventId, clientEventId),
        ),
      );
    expect(matchingAlerts).toHaveLength(1);

    // 3. Reject cross-user limit_id with 400 Bad Request
    await request(app.getHttpServer())
      .post("/api/v1/sync")
      .set("Authorization", `Bearer ${deviceAToken}`)
      .send({
        config_version: 1,
        sessions: [],
        limit_alerts: [
          {
            client_event_id: generateUuidV7(),
            limit_id: foreignLimitId,
            event_type: "threshold_reached",
            triggered_at: atOffsetSec(16000).toISOString(),
            accumulated_sec: 1900,
          },
        ],
      })
      .expect(400);
  });
});
