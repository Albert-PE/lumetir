import { NotFoundException, UnauthorizedException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { AnalyticsRepository } from "./analytics.repository";
import { AnalyticsService } from "./analytics.service";
import { FocusEngineService } from "./focus-engine.service";
import { TimelineBuilderService } from "./timeline-builder.service";

const USER_ID = "01950000-0000-7000-8000-000000000001";
const DEVICE_ID = "01950000-0000-7000-8000-000000000101";
const GROUP_ID = "01950000-0000-7000-8000-000000000201";
const CANONICAL_APP_ID = "01950000-0000-7000-8000-000000000301";

function createMockRepository(overrides: Partial<Record<keyof AnalyticsRepository, unknown>> = {}) {
  return {
    getUserSettings: vi.fn().mockResolvedValue({
      timezone: "America/Argentina/Buenos_Aires",
      captureWindowTitles: false,
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
    }),
    userOwnsDevice: vi.fn().mockResolvedValue(true),
    userCanAccessGroup: vi.fn().mockResolvedValue(true),
    canonicalAppExists: vi.fn().mockResolvedValue(true),
    getPeriodTotals: vi.fn().mockResolvedValue({
      totalActiveSec: 3600,
      rawTotalSec: 4200,
      overlapSec: 600,
    }),
    getPeriodActiveSec: vi.fn().mockResolvedValue(2400),
    getHourlyBreakdown: vi
      .fn()
      .mockResolvedValue(
        Array.from({ length: 24 }, (_, hour) => ({ hour, active_sec: hour === 10 ? 3600 : 0 })),
      ),
    getDailyBreakdown: vi.fn().mockResolvedValue([
      { date: "2026-03-09", active_sec: 1800 },
      { date: "2026-03-10", active_sec: 1800 },
    ]),
    getGroupBreakdown: vi.fn().mockResolvedValue([]),
    getConsolidatedItems: vi.fn().mockResolvedValue({
      items: [],
      totalItemsCount: 0,
    }),
    getClippedSessionsForRhythm: vi.fn().mockResolvedValue([]),
    getHourlyHeatmap: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as AnalyticsRepository;
}

describe("AnalyticsService", () => {
  it("computes single-day summary with previous_period delta_pct, hourly_breakdown, and has_more", async () => {
    const repo = createMockRepository({
      getConsolidatedItems: vi.fn().mockResolvedValue({
        items: [
          {
            canonical_app_id: CANONICAL_APP_ID,
            label: "YouTube",
            icon_slug: "youtube",
            source_type: null,
            raw_identifier: null,
            sources: ["web_domain"],
            group_id: GROUP_ID,
            group_name: "Media & Entertainment",
            total_sec: 3600,
            raw_total_sec: 3600,
            overlap_sec: 0,
            by_device: [],
          },
        ],
        totalItemsCount: 3,
      }),
    });

    const service = new AnalyticsService(
      repo,
      new FocusEngineService(),
      new TimelineBuilderService(),
    );

    const res = await service.getSummary(USER_ID, {
      from: "2026-03-10",
      to: "2026-03-10",
      uncategorized: false,
      limit: 1,
      offset: 0,
    });

    expect(res.timezone).toBe("America/Argentina/Buenos_Aires");
    expect(res.total_active_sec).toBe(3600);
    expect(res.raw_total_sec).toBe(4200);
    expect(res.overlap_sec).toBe(600);
    expect(res.previous_period).toEqual({
      from: "2026-03-09",
      to: "2026-03-09",
      total_active_sec: 2400,
      delta_sec: 1200,
      delta_pct: 50,
    });
    expect(res.hourly_breakdown).toHaveLength(24);
    expect(res.daily_breakdown).toBeNull();
    expect(res.total_items_count).toBe(3);
    expect(res.has_more).toBe(true);
  });

  it("computes multi-day previous_period range and returns delta_pct = null when previous total is 0", async () => {
    const repo = createMockRepository({
      getPeriodActiveSec: vi.fn().mockResolvedValue(0),
    });

    const service = new AnalyticsService(
      repo,
      new FocusEngineService(),
      new TimelineBuilderService(),
    );

    const res = await service.getSummary(USER_ID, {
      from: "2026-03-08",
      to: "2026-03-14",
      uncategorized: false,
      limit: 200,
      offset: 0,
    });

    expect(res.hourly_breakdown).toBeNull();
    expect(res.daily_breakdown).toHaveLength(2);
    expect(res.previous_period).toEqual({
      from: "2026-03-01",
      to: "2026-03-07",
      total_active_sec: 0,
      delta_sec: 3600,
      delta_pct: null,
    });
  });

  it("falls back safely to UTC when an invalid IANA timezone or bare ISO offset is stored in user_settings", async () => {
    const repoInvalid = createMockRepository({
      getUserSettings: vi.fn().mockResolvedValue({
        timezone: "Invalid/Mars_Colony",
        captureWindowTitles: true,
        focusMinBlockSec: 1500,
        focusGraceSec: 60,
      }),
    });

    const serviceInvalid = new AnalyticsService(
      repoInvalid,
      new FocusEngineService(),
      new TimelineBuilderService(),
    );

    const multiDayRes = await serviceInvalid.getRhythm(USER_ID, {
      from: "2026-03-10",
      to: "2026-03-11",
      uncategorized: false,
      include_micro_sessions: false,
    });

    expect(multiDayRes.timezone).toBe("UTC");
    expect(multiDayRes.timeline).toBeNull();
    // Multi-day rhythm must not request window_title even when captureWindowTitles is true
    expect(repoInvalid.getClippedSessionsForRhythm).toHaveBeenCalledWith(
      expect.objectContaining({
        timezone: "UTC",
        captureWindowTitles: false,
      }),
    );

    const repoBareOffset = createMockRepository({
      getUserSettings: vi.fn().mockResolvedValue({
        timezone: "+05:30",
        captureWindowTitles: true,
        focusMinBlockSec: 1500,
        focusGraceSec: 60,
      }),
    });

    const serviceBareOffset = new AnalyticsService(
      repoBareOffset,
      new FocusEngineService(),
      new TimelineBuilderService(),
    );

    const singleDayRes = await serviceBareOffset.getRhythm(USER_ID, {
      from: "2026-03-10",
      to: "2026-03-10",
      uncategorized: false,
      include_micro_sessions: false,
    });

    expect(singleDayRes.timezone).toBe("UTC");
    expect(repoBareOffset.getClippedSessionsForRhythm).toHaveBeenCalledWith(
      expect.objectContaining({
        timezone: "UTC",
        captureWindowTitles: true,
      }),
    );
  });

  it("throws 404 when device_id, group_id, or canonical_app_id is missing/inaccessible, and 401 when user settings are missing", async () => {
    const serviceMissingDevice = new AnalyticsService(
      createMockRepository({ userOwnsDevice: vi.fn().mockResolvedValue(false) }),
      new FocusEngineService(),
      new TimelineBuilderService(),
    );
    await expect(
      serviceMissingDevice.getSummary(USER_ID, {
        from: "2026-03-10",
        to: "2026-03-10",
        device_id: DEVICE_ID,
        uncategorized: false,
        limit: 200,
        offset: 0,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const serviceMissingGroup = new AnalyticsService(
      createMockRepository({ userCanAccessGroup: vi.fn().mockResolvedValue(false) }),
      new FocusEngineService(),
      new TimelineBuilderService(),
    );
    await expect(
      serviceMissingGroup.getRhythm(USER_ID, {
        from: "2026-03-10",
        to: "2026-03-10",
        group_id: GROUP_ID,
        uncategorized: false,
        include_micro_sessions: false,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const serviceMissingApp = new AnalyticsService(
      createMockRepository({ canonicalAppExists: vi.fn().mockResolvedValue(false) }),
      new FocusEngineService(),
      new TimelineBuilderService(),
    );
    await expect(
      serviceMissingApp.getSummary(USER_ID, {
        from: "2026-03-10",
        to: "2026-03-10",
        canonical_app_id: CANONICAL_APP_ID,
        uncategorized: false,
        limit: 200,
        offset: 0,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const serviceMissingSettings = new AnalyticsService(
      createMockRepository({ getUserSettings: vi.fn().mockResolvedValue(null) }),
      new FocusEngineService(),
      new TimelineBuilderService(),
    );
    await expect(
      serviceMissingSettings.getSummary(USER_ID, {
        from: "2026-03-10",
        to: "2026-03-10",
        uncategorized: false,
        limit: 200,
        offset: 0,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
