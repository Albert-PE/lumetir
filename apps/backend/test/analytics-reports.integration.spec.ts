import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { and, eq, isNull } from "drizzle-orm";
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
  appGroups,
  canonicalApps,
  type DatabaseSchema,
  schema,
  userAppGroupOverrides,
  userIgnoredIdentifiers,
  users,
  userSettings,
} from "../src/database/schema";
import { runCatalogSeed } from "../src/database/seed";

describe("Analytics Summary & Rhythm (/api/v1/analytics) PostgreSQL 16 integration", () => {
  let databaseUrl: string;
  let pool: Pool;
  let db: NodePgDatabase<DatabaseSchema>;
  let app: INestApplication;
  const createdUserIds: string[] = [];

  async function registerUser(tag: string): Promise<{ userId: string; accessToken: string }> {
    const suffix = generateUuidV7();
    const res = await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({
        email: `analytics-${tag}-${suffix}@lumetir.local`,
        password: `strong-analytics-password-${tag}-2026`,
      })
      .expect(201);

    const userId = res.body.user.id as string;
    const accessToken = res.body.access_token as string;
    createdUserIds.push(userId);
    return { userId, accessToken };
  }

  async function registerDevice(
    accessToken: string,
    name: string,
    platform: "windows" | "android" | "linux" | "macos",
  ): Promise<string> {
    const res = await request(app.getHttpServer())
      .post("/api/v1/devices")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ name, platform })
      .expect(201);
    return res.body.device.id as string;
  }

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
          JWT_ACCESS_SECRET: "analytics-reports-integration-access-secret-0001",
          JWT_ACCESS_TTL: "15m",
          JWT_REFRESH_SECRET: "analytics-reports-integration-refresh-secret-0001",
          JWT_REFRESH_TTL: "30d",
          CORS_ORIGIN: "http://localhost:5173",
          COOKIE_SECURE: "false",
          COOKIE_SAME_SITE: "lax",
          THROTTLE_TTL_MS: "60000",
          THROTTLE_LIMIT: "300",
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

  it("enforces JWT auth (401), strict query validation (400), and ownership/existence checks (404)", async () => {
    const userA = await registerUser("guard-a");
    const userB = await registerUser("guard-b");
    const userBDeviceId = await registerDevice(userB.accessToken, "UserB-Laptop", "windows");

    // 401 without Bearer token
    await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-03-10&to=2026-03-10")
      .expect(401);
    await request(app.getHttpServer())
      .get("/api/v1/analytics/rhythm?from=2026-03-10&to=2026-03-10")
      .expect(401);

    // 400 on invalid calendar date, from > to, XOR targets, bad booleans, unknown params
    await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-02-30&to=2026-03-01")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .expect(400);

    await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-03-12&to=2026-03-10")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .expect(400);

    await request(app.getHttpServer())
      .get(
        `/api/v1/analytics/summary?from=2026-03-10&to=2026-03-10&uncategorized=true&group_id=${generateUuidV7()}`,
      )
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .expect(400);

    await request(app.getHttpServer())
      .get("/api/v1/analytics/rhythm?from=2026-03-10&to=2026-03-10&include_micro_sessions=yes")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .expect(400);

    await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-03-10&to=2026-03-10&unknown_param=1")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .expect(400);

    // 404 on non-owned device_id, non-existent group_id, non-existent canonical_app_id
    await request(app.getHttpServer())
      .get(`/api/v1/analytics/summary?from=2026-03-10&to=2026-03-10&device_id=${userBDeviceId}`)
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/api/v1/analytics/rhythm?from=2026-03-10&to=2026-03-10&group_id=${generateUuidV7()}`)
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(
        `/api/v1/analytics/summary?from=2026-03-10&to=2026-03-10&canonical_app_id=${generateUuidV7()}`,
      )
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .expect(404);
  });

  it("computes single-day & multi-day summary with user timezone, >2h cross-midnight clipping, previous_period deltas, and DST safety", async () => {
    const user = await registerUser("tz-summary");
    const deviceId = await registerDevice(user.accessToken, "Desktop-AR", "windows");

    // Configure America/Argentina/Buenos_Aires (UTC-3 year-round)
    await db
      .update(userSettings)
      .set({ timezone: "America/Argentina/Buenos_Aires" })
      .where(eq(userSettings.userId, user.userId));

    const [vscodeApp] = await db
      .select()
      .from(canonicalApps)
      .where(eq(canonicalApps.slug, "visual-studio-code"));
    expect(vscodeApp).toBeDefined();

    // Local 2026-03-09 in UTC-3 = [2026-03-09T03:00:00Z, 2026-03-10T03:00:00Z)
    // Local 2026-03-10 in UTC-3 = [2026-03-10T03:00:00Z, 2026-03-11T03:00:00Z)
    // 1) Previous day (2026-03-09 local 10:00-11:00 -> 13:00-14:00Z): 3600s
    // 2) Cross-midnight 5-hour session (> 2h lookback test!):
    //    Local 2026-03-09 21:00 -> Local 2026-03-10 02:00 (2026-03-10T00:00:00Z -> 2026-03-10T05:00:00Z)
    //    Clips to 3h (10800s) on 2026-03-09 and 2h (7200s, hours 0 and 1) on 2026-03-10!
    // 3) Day 2 (2026-03-10 local 14:00-15:00 -> 17:00-18:00Z): 3600s (hour 14)
    await db.insert(activitySessions).values([
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        startedAt: new Date("2026-03-09T13:00:00.000Z"),
        endedAt: new Date("2026-03-09T14:00:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        startedAt: new Date("2026-03-10T00:00:00.000Z"),
        endedAt: new Date("2026-03-10T05:00:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        startedAt: new Date("2026-03-10T17:00:00.000Z"),
        endedAt: new Date("2026-03-10T18:00:00.000Z"),
      },
    ]);

    // Single-day query for 2026-03-10:
    // Current total = 7200 (00:00-02:00 clipped) + 3600 (14:00-15:00) = 10800s
    // Previous day (2026-03-09) total = 3600 (10:00-11:00) + 10800 (21:00-24:00 clipped) = 14400s
    // delta_sec = 10800 - 14400 = -3600; delta_pct = -25.0
    const singleDayRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-03-10&to=2026-03-10")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(singleDayRes.body.timezone).toBe("America/Argentina/Buenos_Aires");
    expect(singleDayRes.body.total_active_sec).toBe(10800);
    expect(singleDayRes.body.raw_total_sec).toBe(10800);
    expect(singleDayRes.body.overlap_sec).toBe(0);
    expect(singleDayRes.body.previous_period).toEqual({
      from: "2026-03-09",
      to: "2026-03-09",
      total_active_sec: 14400,
      delta_sec: -3600,
      delta_pct: -25,
    });
    expect(singleDayRes.body.daily_breakdown).toBeNull();
    expect(singleDayRes.body.hourly_breakdown).toHaveLength(24);
    expect(singleDayRes.body.hourly_breakdown[0]).toEqual({ hour: 0, active_sec: 3600 });
    expect(singleDayRes.body.hourly_breakdown[1]).toEqual({ hour: 1, active_sec: 3600 });
    expect(singleDayRes.body.hourly_breakdown[2]).toEqual({ hour: 2, active_sec: 0 });
    expect(singleDayRes.body.hourly_breakdown[14]).toEqual({ hour: 14, active_sec: 3600 });

    // Single-day query for 2026-03-09 where previous day (2026-03-08) has 0s -> delta_pct must be null
    const zeroPrevRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-03-09&to=2026-03-09")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(zeroPrevRes.body.total_active_sec).toBe(14400);
    expect(zeroPrevRes.body.previous_period).toEqual({
      from: "2026-03-08",
      to: "2026-03-08",
      total_active_sec: 0,
      delta_sec: 14400,
      delta_pct: null,
    });

    // Multi-day query 2026-03-09..2026-03-11 (zero-fills 2026-03-11!)
    const multiDayRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-03-09&to=2026-03-11")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(multiDayRes.body.hourly_breakdown).toBeNull();
    expect(multiDayRes.body.daily_breakdown).toEqual([
      { date: "2026-03-09", active_sec: 14400 },
      { date: "2026-03-10", active_sec: 10800 },
      { date: "2026-03-11", active_sec: 0 },
    ]);

    // Verify DST transitions in America/New_York (spring-forward 23h + fall-back 25h) both return 24 hourly buckets
    await db
      .update(userSettings)
      .set({ timezone: "America/New_York" })
      .where(eq(userSettings.userId, user.userId));

    const dstSpringRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-03-08&to=2026-03-08")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);
    expect(dstSpringRes.body.hourly_breakdown).toHaveLength(24);
    expect(
      (dstSpringRes.body.hourly_breakdown as Array<{ hour: number }>).map((p) => p.hour),
    ).toEqual(Array.from({ length: 24 }, (_, idx) => idx));

    const dstFallRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-11-01&to=2026-11-01")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);
    expect(dstFallRes.body.hourly_breakdown).toHaveLength(24);
  });

  it("consolidates canonical apps & case-insensitive unmapped items, applies 5-level overrides, ignore-list, target filters, and KPI-invariant pagination/search", async () => {
    const user = await registerUser("consolidation");
    const laptopId = await registerDevice(user.accessToken, "Laptop-Win", "windows");
    const phoneId = await registerDevice(user.accessToken, "Phone-Android", "android");

    const [youtubeApp] = await db
      .select()
      .from(canonicalApps)
      .where(eq(canonicalApps.slug, "youtube"));
    const [vscodeApp] = await db
      .select()
      .from(canonicalApps)
      .where(eq(canonicalApps.slug, "visual-studio-code"));
    const [devGroup] = await db
      .select()
      .from(appGroups)
      .where(and(isNull(appGroups.userId), eq(appGroups.slug, "development")));
    const [prodGroup] = await db
      .select()
      .from(appGroups)
      .where(and(isNull(appGroups.userId), eq(appGroups.slug, "productivity")));
    const [mediaGroup] = await db
      .select()
      .from(appGroups)
      .where(and(isNull(appGroups.userId), eq(appGroups.slug, "media")));
    const [socialGroup] = await db
      .select()
      .from(appGroups)
      .where(and(isNull(appGroups.userId), eq(appGroups.slug, "social")));

    expect(youtubeApp).toBeDefined();
    expect(vscodeApp).toBeDefined();
    expect(devGroup).toBeDefined();
    expect(prodGroup).toBeDefined();
    expect(mediaGroup).toBeDefined();
    expect(socialGroup).toBeDefined();

    // 5-level override setup on YouTube (default group: Media):
    // - Level 4 (global canonical YouTube) -> Productivity
    // - Level 3 (device Laptop canonical YouTube) -> Social
    // - Level 2 (global raw web_domain youtube.com) -> Development
    // - Level 1 (device Laptop raw web_domain youtube.com) -> Productivity (wins on Laptop web_domain!)
    //   Meanwhile Phone android_app com.google.android.youtube falls through to Level 4 -> Productivity!
    // Also test global raw override vs device raw override on an unmapped domain:
    // - "override-test.dev" global -> Social, device Laptop -> Development (wins on Laptop!)
    await db.insert(userAppGroupOverrides).values([
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: null,
        canonicalAppId: youtubeApp.id,
        appGroupId: prodGroup.id,
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: laptopId,
        canonicalAppId: youtubeApp.id,
        appGroupId: socialGroup.id,
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: null,
        rawSourceType: "web_domain",
        rawIdentifier: "youtube.com",
        appGroupId: devGroup.id,
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: laptopId,
        rawSourceType: "web_domain",
        rawIdentifier: "youtube.com",
        appGroupId: prodGroup.id,
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: null,
        rawSourceType: "web_domain",
        rawIdentifier: "override-test.dev",
        appGroupId: socialGroup.id,
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: laptopId,
        rawSourceType: "web_domain",
        rawIdentifier: "override-test.dev",
        appGroupId: devGroup.id,
      },
    ]);

    // Non-destructive ignore rules:
    // - Global ignore: web_domain "blocked-global.example"
    // - Device-scoped ignore: desktop_app "blocked-laptop.exe" on Laptop only
    await db.insert(userIgnoredIdentifiers).values([
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: null,
        sourceType: "web_domain",
        rawIdentifier: "blocked-global.example",
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: laptopId,
        sourceType: "desktop_app",
        rawIdentifier: "blocked-laptop.exe",
      },
    ]);

    // Sessions on 2026-04-01 (UTC):
    // 1. YouTube cross-platform overlapping:
    //    Laptop web_domain youtube.com [10:00, 10:30) = 1800s (effective group: Productivity via Level 1)
    //    Phone android_app com.google.android.youtube [10:15, 10:45) = 1800s (effective group: Productivity via Level 4)
    //    -> Consolidated YouTube: total_sec=2700, raw_total_sec=3600, overlap_sec=900, sources=["android_app", "web_domain"]
    // 2. Unmapped case-insensitive consolidation:
    //    Laptop desktop_app "CustomTool.exe" [11:00, 11:10) = 600s (Uncategorized)
    //    Laptop desktop_app "customtool.exe" [11:15, 11:20) = 300s (Uncategorized)
    //    -> ONE unmapped item: label="CustomTool.exe", raw_identifier="customtool.exe", total_sec=900, group_id=null
    // 3. Override precedence check on unmapped domain:
    //    Laptop web_domain "override-test.dev" [12:00, 12:10) = 600s (Development via Level 1!)
    //    Phone web_domain "override-test.dev" [12:20, 12:25) = 300s (Social via Level 2!)
    // 4. Ignored sessions:
    //    Phone web_domain "BLOCKED-GLOBAL.example" [13:00, 13:30) -> MUST be excluded!
    //    Laptop desktop_app "Blocked-Laptop.exe" [13:00, 13:30) -> MUST be excluded!
    //    Phone desktop_app "Blocked-Laptop.exe" [14:00, 14:05) -> NOT ignored on Phone (300s, Uncategorized)!
    await db.insert(activitySessions).values([
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: laptopId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: youtubeApp.id,
        sourceType: "web_domain",
        rawIdentifier: "youtube.com",
        startedAt: new Date("2026-04-01T10:00:00.000Z"),
        endedAt: new Date("2026-04-01T10:30:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: phoneId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: youtubeApp.id,
        sourceType: "android_app",
        rawIdentifier: "com.google.android.youtube",
        startedAt: new Date("2026-04-01T10:15:00.000Z"),
        endedAt: new Date("2026-04-01T10:45:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: laptopId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: null,
        sourceType: "desktop_app",
        rawIdentifier: "CustomTool.exe",
        startedAt: new Date("2026-04-01T11:00:00.000Z"),
        endedAt: new Date("2026-04-01T11:10:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: laptopId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: null,
        sourceType: "desktop_app",
        rawIdentifier: "customtool.exe",
        startedAt: new Date("2026-04-01T11:15:00.000Z"),
        endedAt: new Date("2026-04-01T11:20:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: laptopId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: null,
        sourceType: "web_domain",
        rawIdentifier: "override-test.dev",
        startedAt: new Date("2026-04-01T12:00:00.000Z"),
        endedAt: new Date("2026-04-01T12:10:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: phoneId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: null,
        sourceType: "web_domain",
        rawIdentifier: "override-test.dev",
        startedAt: new Date("2026-04-01T12:20:00.000Z"),
        endedAt: new Date("2026-04-01T12:25:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: phoneId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: null,
        sourceType: "web_domain",
        rawIdentifier: "BLOCKED-GLOBAL.example",
        startedAt: new Date("2026-04-01T13:00:00.000Z"),
        endedAt: new Date("2026-04-01T13:30:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: laptopId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: null,
        sourceType: "desktop_app",
        rawIdentifier: "Blocked-Laptop.exe",
        startedAt: new Date("2026-04-01T13:00:00.000Z"),
        endedAt: new Date("2026-04-01T13:30:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: phoneId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: null,
        sourceType: "desktop_app",
        rawIdentifier: "Blocked-Laptop.exe",
        startedAt: new Date("2026-04-01T14:00:00.000Z"),
        endedAt: new Date("2026-04-01T14:05:00.000Z"),
      },
    ]);

    // Full summary:
    // Total deduplicated = 2700 (YT) + 900 (CustomTool) + 600 (override-test Dev) + 300 (override-test Social) + 300 (Blocked-Laptop on Phone) = 4800s
    // Raw total = 3600 (YT) + 900 + 600 + 300 + 300 = 5700s; overlap = 900s
    const fullRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-04-01&to=2026-04-01")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(fullRes.body.total_active_sec).toBe(4800);
    expect(fullRes.body.raw_total_sec).toBe(5700);
    expect(fullRes.body.overlap_sec).toBe(900);
    expect(fullRes.body.total_items_count).toBe(4);
    expect(fullRes.body.has_more).toBe(false);

    // Groups verify 5-level override resolution + Uncategorized metadata
    expect(fullRes.body.groups).toEqual([
      {
        group_id: prodGroup.id,
        name: prodGroup.name,
        color: prodGroup.color,
        is_focusable: prodGroup.isFocusable,
        total_sec: 2700,
        raw_total_sec: 3600,
        overlap_sec: 900,
      },
      {
        group_id: null,
        name: "Uncategorized",
        color: "#6B7280",
        is_focusable: false,
        total_sec: 1200,
        raw_total_sec: 1200,
        overlap_sec: 0,
      },
      {
        group_id: devGroup.id,
        name: devGroup.name,
        color: devGroup.color,
        is_focusable: devGroup.isFocusable,
        total_sec: 600,
        raw_total_sec: 600,
        overlap_sec: 0,
      },
      {
        group_id: socialGroup.id,
        name: socialGroup.name,
        color: socialGroup.color,
        is_focusable: socialGroup.isFocusable,
        total_sec: 300,
        raw_total_sec: 300,
        overlap_sec: 0,
      },
    ]);

    // Item 0: consolidated YouTube across web_domain + android_app
    expect(fullRes.body.items[0]).toEqual({
      canonical_app_id: youtubeApp.id,
      label: "YouTube",
      icon_slug: youtubeApp.iconSlug,
      source_type: null,
      raw_identifier: null,
      sources: ["android_app", "web_domain"],
      group_id: prodGroup.id,
      group_name: prodGroup.name,
      total_sec: 2700,
      raw_total_sec: 3600,
      overlap_sec: 900,
      by_device: [
        { device_id: laptopId, device_name: "Laptop-Win", platform: "windows", total_sec: 1800 },
        { device_id: phoneId, device_name: "Phone-Android", platform: "android", total_sec: 1800 },
      ],
    });

    // Item 1: CustomTool.exe + customtool.exe consolidated into ONE item under Uncategorized
    const customToolItem = (fullRes.body.items as Array<{ raw_identifier: string | null }>).find(
      (item) => item.raw_identifier === "customtool.exe",
    );
    expect(customToolItem).toEqual({
      canonical_app_id: null,
      label: "CustomTool.exe",
      icon_slug: null,
      source_type: "desktop_app",
      raw_identifier: "customtool.exe",
      sources: ["desktop_app"],
      group_id: null,
      group_name: "Uncategorized",
      total_sec: 900,
      raw_total_sec: 900,
      overlap_sec: 0,
      by_device: [
        { device_id: laptopId, device_name: "Laptop-Win", platform: "windows", total_sec: 900 },
      ],
    });

    // Item 2: override-test.dev dominant group = Development (600s > 300s Social)
    const overrideItem = (fullRes.body.items as Array<{ raw_identifier: string | null }>).find(
      (item) => item.raw_identifier === "override-test.dev",
    );
    expect(overrideItem).toMatchObject({
      label: "override-test.dev",
      group_id: devGroup.id,
      group_name: devGroup.name,
      total_sec: 900,
    });

    // Search + pagination MUST leave KPIs, groups[], and time series invariant!
    const searchedRes = await request(app.getHttpServer())
      .get(
        "/api/v1/analytics/summary?from=2026-04-01&to=2026-04-01&search=customtool&limit=1&offset=0",
      )
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(searchedRes.body.total_active_sec).toBe(4800);
    expect(searchedRes.body.groups).toHaveLength(4);
    expect(searchedRes.body.total_items_count).toBe(1);
    expect(searchedRes.body.has_more).toBe(false);
    expect(searchedRes.body.items).toHaveLength(1);
    expect(searchedRes.body.items[0].raw_identifier).toBe("customtool.exe");

    const pagedRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-04-01&to=2026-04-01&limit=2&offset=1")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(pagedRes.body.total_active_sec).toBe(4800);
    expect(pagedRes.body.total_items_count).toBe(4);
    expect(pagedRes.body.items).toHaveLength(2);
    expect(pagedRes.body.has_more).toBe(true);

    // Target filters: group_id, uncategorized=true, canonical_app_id, source_type + raw_identifier
    const byGroupRes = await request(app.getHttpServer())
      .get(`/api/v1/analytics/summary?from=2026-04-01&to=2026-04-01&group_id=${devGroup.id}`)
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);
    expect(byGroupRes.body.total_active_sec).toBe(600);
    expect(byGroupRes.body.items).toHaveLength(1);

    const byUncatRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/summary?from=2026-04-01&to=2026-04-01&uncategorized=true")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);
    expect(byUncatRes.body.total_active_sec).toBe(1200);
    expect(byUncatRes.body.groups).toHaveLength(1);
    expect(byUncatRes.body.groups[0].group_id).toBeNull();

    const byCanonicalRes = await request(app.getHttpServer())
      .get(
        `/api/v1/analytics/summary?from=2026-04-01&to=2026-04-01&canonical_app_id=${youtubeApp.id}`,
      )
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);
    expect(byCanonicalRes.body.total_active_sec).toBe(2700);
    expect(byCanonicalRes.body.overlap_sec).toBe(900);

    const byRawRes = await request(app.getHttpServer())
      .get(
        "/api/v1/analytics/summary?from=2026-04-01&to=2026-04-01&source_type=desktop_app&raw_identifier=CUSTOMTOOL.EXE",
      )
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);
    expect(byRawRes.body.total_active_sec).toBe(900);
    expect(byRawRes.body.items).toHaveLength(1);
  });

  it("computes single-day & multi-day rhythm: focus blocks, context switches, sparse hourly_heatmap, timeline coalescing, micro-blip toggle, and window_title privacy", async () => {
    const user = await registerUser("rhythm");
    const workstationId = await registerDevice(user.accessToken, "Workstation-PC", "windows");
    const phoneId = await registerDevice(user.accessToken, "Android-Phone", "android");

    const [vscodeApp] = await db
      .select()
      .from(canonicalApps)
      .where(eq(canonicalApps.slug, "visual-studio-code"));
    const [instagramApp] = await db
      .select()
      .from(canonicalApps)
      .where(eq(canonicalApps.slug, "instagram"));
    const [devGroup] = await db
      .select()
      .from(appGroups)
      .where(and(isNull(appGroups.userId), eq(appGroups.slug, "development")));

    expect(vscodeApp).toBeDefined();
    expect(instagramApp).toBeDefined();
    expect(devGroup).toBeDefined();

    // Keep capture_window_titles = false initially (default), focus_min_block_sec = 1500, focus_grace_sec = 60
    // Day 1 (2026-05-01 UTC):
    // - Workstation VS Code chunk 1: [09:00:00, 10:00:00) (3600s, window_title set in DB to verify SQL masking!)
    // - Workstation VS Code chunk 2: [10:00:00, 10:30:00) (1800s -> coalesces into single 5400s timeline block & focus block!)
    // - Workstation 10s micro-blip Instagram: [10:30:00, 10:30:10) (10s < 15s -> dropped in collapsed timeline & ignored in context_switches)
    // - Workstation VS Code resumes: [10:30:10, 10:40:00) (590s -> bridges < 60s focus grace & re-coalesces in collapsed timeline!)
    // - Long interruption on Phone Instagram: [11:00:00, 11:10:00) (600s, sustained transition Dev -> Social = 1 switch)
    // Day 2 (2026-05-02 UTC):
    // - Workstation VS Code: [14:00:00, 14:30:00) (1800s focus block on Day 2)
    await db.insert(activitySessions).values([
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: workstationId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        windowTitle: "secret-roadmap.md - Visual Studio Code",
        startedAt: new Date("2026-05-01T09:00:00.000Z"),
        endedAt: new Date("2026-05-01T10:00:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: workstationId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        windowTitle: "secret-roadmap.md - Visual Studio Code",
        startedAt: new Date("2026-05-01T10:00:00.000Z"),
        endedAt: new Date("2026-05-01T10:30:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: workstationId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: instagramApp.id,
        sourceType: "web_domain",
        rawIdentifier: "instagram.com",
        windowTitle: "Instagram",
        startedAt: new Date("2026-05-01T10:30:00.000Z"),
        endedAt: new Date("2026-05-01T10:30:10.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: workstationId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        windowTitle: "secret-roadmap.md - Visual Studio Code",
        startedAt: new Date("2026-05-01T10:30:10.000Z"),
        endedAt: new Date("2026-05-01T10:40:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: phoneId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: instagramApp.id,
        sourceType: "android_app",
        rawIdentifier: "com.instagram.android",
        windowTitle: null,
        startedAt: new Date("2026-05-01T11:00:00.000Z"),
        endedAt: new Date("2026-05-01T11:10:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: workstationId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        windowTitle: "day2.ts - Visual Studio Code",
        startedAt: new Date("2026-05-02T14:00:00.000Z"),
        endedAt: new Date("2026-05-02T14:30:00.000Z"),
      },
    ]);

    // 1. Single-day rhythm with default include_micro_sessions=false and capture_window_titles=false
    const day1HiddenRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/rhythm?from=2026-05-01&to=2026-05-01")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    // Focus block: 3600 + 1800 + 590 = 5990s (10s Instagram excursion bridged without inflating duration_sec!)
    expect(day1HiddenRes.body.total_focus_sec).toBe(5990);
    expect(day1HiddenRes.body.longest_focus_block_sec).toBe(5990);
    expect(day1HiddenRes.body.focus_blocks).toEqual([
      {
        group_id: devGroup.id,
        group_name: devGroup.name,
        group_color: devGroup.color,
        started_at: "2026-05-01T09:00:00.000Z",
        ended_at: "2026-05-01T10:40:00.000Z",
        duration_sec: 5990,
      },
    ]);
    // 10s Instagram micro-blip ignored; only Dev -> Phone Social = 1 context switch
    expect(day1HiddenRes.body.context_switches).toBe(1);

    // Sparse hourly heatmap on 2026-05-01: hours 9 (3600s), 10 (2400s), 11 (600s)
    expect(day1HiddenRes.body.hourly_heatmap).toEqual([
      { date: "2026-05-01", hour: 9, active_sec: 3600 },
      { date: "2026-05-01", hour: 10, active_sec: 2400 },
      { date: "2026-05-01", hour: 11, active_sec: 600 },
    ]);

    // Timeline: 2 lanes sorted alphabetically (Android-Phone, Workstation-PC)
    expect(day1HiddenRes.body.timeline).not.toBeNull();
    expect(day1HiddenRes.body.timeline.date).toBe("2026-05-01");
    expect(day1HiddenRes.body.timeline.include_micro_sessions).toBe(false);
    expect(
      (day1HiddenRes.body.timeline.lanes as Array<{ device_name: string }>).map(
        (lane) => lane.device_name,
      ),
    ).toEqual(["Android-Phone", "Workstation-PC"]);

    // Workstation-PC lane: 60m + 30m chunks coalesced, 10s Instagram dropped, remaining VS Code re-coalesced into 1 block!
    // AND window_title MUST be null because capture_window_titles = false!
    const workstationLaneHidden = day1HiddenRes.body.timeline.lanes[1];
    expect(workstationLaneHidden.blocks).toHaveLength(1);
    expect(workstationLaneHidden.blocks[0]).toMatchObject({
      canonical_app_id: vscodeApp.id,
      label: "Visual Studio Code",
      window_title: null,
      started_at: "2026-05-01T09:00:00.000Z",
      ended_at: "2026-05-01T10:40:00.000Z",
      duration_sec: 6000,
    });

    // 2. Enable capture_window_titles = true and query with include_micro_sessions=true
    await db
      .update(userSettings)
      .set({ captureWindowTitles: true })
      .where(eq(userSettings.userId, user.userId));

    const day1RawRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/rhythm?from=2026-05-01&to=2026-05-01&include_micro_sessions=true")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(day1RawRes.body.timeline.include_micro_sessions).toBe(true);
    const workstationLaneRaw = day1RawRes.body.timeline.lanes[1];
    // Chunk 1 + Chunk 2 coalesce to [09:00, 10:30), then 10s Instagram preserved, then VS Code [10:30:10, 10:40) -> 3 blocks!
    expect(workstationLaneRaw.blocks).toHaveLength(3);
    expect(workstationLaneRaw.blocks[0]).toMatchObject({
      label: "Visual Studio Code",
      window_title: "secret-roadmap.md - Visual Studio Code",
      duration_sec: 5400,
    });
    expect(workstationLaneRaw.blocks[1]).toMatchObject({
      label: "Instagram",
      window_title: "Instagram",
      duration_sec: 10,
    });
    expect(workstationLaneRaw.blocks[2]).toMatchObject({
      label: "Visual Studio Code",
      window_title: "secret-roadmap.md - Visual Studio Code",
      duration_sec: 590,
    });

    // 3. Multi-day rhythm (2026-05-01..2026-05-02): timeline MUST be null; heatmap + focus_blocks span both days
    const multiDayRhythmRes = await request(app.getHttpServer())
      .get("/api/v1/analytics/rhythm?from=2026-05-01&to=2026-05-02")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(multiDayRhythmRes.body.timeline).toBeNull();
    expect(multiDayRhythmRes.body.focus_blocks).toHaveLength(2);
    expect(multiDayRhythmRes.body.total_focus_sec).toBe(5990 + 1800);
    expect(multiDayRhythmRes.body.longest_focus_block_sec).toBe(5990);
    expect(multiDayRhythmRes.body.hourly_heatmap).toEqual([
      { date: "2026-05-01", hour: 9, active_sec: 3600 },
      { date: "2026-05-01", hour: 10, active_sec: 2400 },
      { date: "2026-05-01", hour: 11, active_sec: 600 },
      { date: "2026-05-02", hour: 14, active_sec: 1800 },
    ]);

    // 4. Filtered rhythm queries (device_id, group_id, canonical_app_id):
    //    Verify device scoping on Day 1 and pre-target-filter interruption preservation on Day 3 (2026-05-03).
    const day1DeviceRes = await request(app.getHttpServer())
      .get(`/api/v1/analytics/rhythm?from=2026-05-01&to=2026-05-01&device_id=${workstationId}`)
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(day1DeviceRes.body.total_focus_sec).toBe(5990);
    expect(day1DeviceRes.body.context_switches).toBe(0);
    expect(day1DeviceRes.body.hourly_heatmap).toEqual([
      { date: "2026-05-01", hour: 9, active_sec: 3600 },
      { date: "2026-05-01", hour: 10, active_sec: 2400 },
    ]);
    expect(day1DeviceRes.body.timeline.lanes).toHaveLength(1);
    expect(day1DeviceRes.body.timeline.lanes[0].device_id).toBe(workstationId);

    const [githubApp] = await db
      .select()
      .from(canonicalApps)
      .where(eq(canonicalApps.slug, "github"));
    expect(githubApp).toBeDefined();

    // Seed Day 3 (2026-05-03 UTC):
    // - Workstation VS Code (Dev): [09:00, 09:20) (1200s)
    // - Phone Instagram (Social):  [09:20, 09:22) (120s >= 60s grace -> MUST break the 09:00 Dev block even when filtered!)
    // - Workstation VS Code (Dev): [09:22, 09:42) (1200s)
    // - Workstation VS Code (Dev): [10:00, 10:30) (1800s -> qualifying Dev focus block containing VS Code)
    // - Workstation GitHub (Dev):  [11:00, 11:30) (1800s -> qualifying Dev focus block WITHOUT VS Code)
    await db.insert(activitySessions).values([
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: workstationId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        windowTitle: "day3-part1.ts - Visual Studio Code",
        startedAt: new Date("2026-05-03T09:00:00.000Z"),
        endedAt: new Date("2026-05-03T09:20:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: phoneId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: instagramApp.id,
        sourceType: "android_app",
        rawIdentifier: "com.instagram.android",
        windowTitle: null,
        startedAt: new Date("2026-05-03T09:20:00.000Z"),
        endedAt: new Date("2026-05-03T09:22:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: workstationId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        windowTitle: "day3-part2.ts - Visual Studio Code",
        startedAt: new Date("2026-05-03T09:22:00.000Z"),
        endedAt: new Date("2026-05-03T09:42:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: workstationId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: vscodeApp.id,
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
        windowTitle: "day3-focus.ts - Visual Studio Code",
        startedAt: new Date("2026-05-03T10:00:00.000Z"),
        endedAt: new Date("2026-05-03T10:30:00.000Z"),
      },
      {
        id: generateUuidV7(),
        userId: user.userId,
        deviceId: workstationId,
        clientSessionId: generateUuidV7(),
        canonicalAppId: githubApp.id,
        sourceType: "web_domain",
        rawIdentifier: "github.com",
        windowTitle: "Pull Requests - GitHub",
        startedAt: new Date("2026-05-03T11:00:00.000Z"),
        endedAt: new Date("2026-05-03T11:30:00.000Z"),
      },
    ]);

    // Filter by group_id = Development:
    // - 09:00..09:42 MUST remain broken by the 120s Phone Instagram interruption (no fake 2400s block!)
    // - Only 10:00..10:30 (1800s) and 11:00..11:30 (1800s) qualify -> total_focus_sec = 3600
    // - hourly_heatmap excludes the 120s Instagram interruption (hour 9 = 2400s, not 2520s)
    // - timeline includes ONLY Workstation-PC Development blocks (Phone Instagram excluded)
    const day3ByGroupRes = await request(app.getHttpServer())
      .get(`/api/v1/analytics/rhythm?from=2026-05-03&to=2026-05-03&group_id=${devGroup.id}`)
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(day3ByGroupRes.body.total_focus_sec).toBe(3600);
    expect(day3ByGroupRes.body.longest_focus_block_sec).toBe(1800);
    expect(day3ByGroupRes.body.focus_blocks).toHaveLength(2);
    expect(day3ByGroupRes.body.focus_blocks[0].started_at).toBe("2026-05-03T10:00:00.000Z");
    expect(day3ByGroupRes.body.focus_blocks[1].started_at).toBe("2026-05-03T11:00:00.000Z");
    expect(day3ByGroupRes.body.context_switches).toBe(2);
    expect(day3ByGroupRes.body.hourly_heatmap).toEqual([
      { date: "2026-05-03", hour: 9, active_sec: 2400 },
      { date: "2026-05-03", hour: 10, active_sec: 1800 },
      { date: "2026-05-03", hour: 11, active_sec: 1800 },
    ]);
    expect(day3ByGroupRes.body.timeline.lanes).toHaveLength(1);
    expect(day3ByGroupRes.body.timeline.lanes[0].device_id).toBe(workstationId);
    expect(day3ByGroupRes.body.timeline.lanes[0].blocks).toHaveLength(4);

    // Filter by canonical_app_id = VS Code:
    // - 09:00..09:42 remains broken by Phone Instagram
    // - 11:00..11:30 GitHub focus block is excluded by canonical_app_id post-filtering
    // - Only 10:00..10:30 (1800s) remains; heatmap & timeline exclude GitHub and Instagram
    const day3ByCanonicalRes = await request(app.getHttpServer())
      .get(
        `/api/v1/analytics/rhythm?from=2026-05-03&to=2026-05-03&canonical_app_id=${vscodeApp.id}`,
      )
      .set("Authorization", `Bearer ${user.accessToken}`)
      .expect(200);

    expect(day3ByCanonicalRes.body.total_focus_sec).toBe(1800);
    expect(day3ByCanonicalRes.body.longest_focus_block_sec).toBe(1800);
    expect(day3ByCanonicalRes.body.focus_blocks).toEqual([
      {
        group_id: devGroup.id,
        group_name: devGroup.name,
        group_color: devGroup.color,
        started_at: "2026-05-03T10:00:00.000Z",
        ended_at: "2026-05-03T10:30:00.000Z",
        duration_sec: 1800,
      },
    ]);
    expect(day3ByCanonicalRes.body.hourly_heatmap).toEqual([
      { date: "2026-05-03", hour: 9, active_sec: 2400 },
      { date: "2026-05-03", hour: 10, active_sec: 1800 },
    ]);
    expect(day3ByCanonicalRes.body.timeline.lanes).toHaveLength(1);
    expect(day3ByCanonicalRes.body.timeline.lanes[0].blocks).toHaveLength(3);
    expect(
      (
        day3ByCanonicalRes.body.timeline.lanes[0].blocks as Array<{ canonical_app_id: string }>
      ).every((block) => block.canonical_app_id === vscodeApp.id),
    ).toBe(true);
  });
});
