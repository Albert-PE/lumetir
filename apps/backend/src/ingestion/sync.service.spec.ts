import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { DrizzleDb } from "../database/database.module";
import type { AuthenticatedDevice } from "../devices/device-token.guard";
import {
  MAX_SESSION_SPAN_SEC,
  PG_INT4_MAX,
  type SyncRequest,
  syncRequestSchema,
  syncSessionItemSchema,
} from "./sync.schemas";
import { SyncService } from "./sync.service";

const sampleDevice: AuthenticatedDevice = {
  deviceId: "01950000-0000-7000-8000-000000000100",
  userId: "01950000-0000-7000-8000-000000000001",
  name: "Work-PC",
  platform: "windows",
  afkThresholdSec: 180,
};

function makeQueryResultChain<T>(rows: T[]) {
  const result = Promise.resolve(rows) as Promise<T[]> & {
    limit: ReturnType<typeof vi.fn>;
  };
  result.limit = vi.fn().mockResolvedValue(rows);
  return {
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue(result),
    }),
  };
}

describe("SyncService", () => {
  it("strips window_title when capture_window_titles is false and omits config_snapshot when versions match", async () => {
    const insertedSessionBatches: Array<Array<Record<string, unknown>>> = [];

    const tx = {
      select: vi.fn().mockReturnValueOnce(
        makeQueryResultChain([
          {
            canonicalAppId: "01950000-0000-7000-8000-000000000500",
            sourceType: "desktop_app",
            rawIdentifier: "code.exe",
          },
        ]),
      ),
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockImplementation((rows: Array<Record<string, unknown>>) => {
          insertedSessionBatches.push(rows);
          return {
            onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
          };
        }),
      }),
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue(undefined),
        }),
      }),
    };

    const db = {
      select: vi.fn().mockReturnValueOnce(
        makeQueryResultChain([
          {
            timezone: "UTC",
            captureWindowTitles: false,
            afkThresholdSec: 300,
            configVersion: 3,
          },
        ]),
      ),
      transaction: vi.fn().mockImplementation(async (cb: (trx: typeof tx) => unknown) => cb(tx)),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    } as unknown as DrizzleDb;

    const service = new SyncService(db);
    const payload: SyncRequest = {
      config_version: 3,
      sessions: [
        {
          client_session_id: "01950000-0000-7000-8000-000000000201",
          source_type: "desktop_app",
          raw_identifier: "Code.exe",
          window_title: "Confidential Payroll.xlsx",
          started_at: "2026-12-02T10:00:00.000Z",
          ended_at: "2026-12-02T10:15:00.000Z",
        },
      ],
      limit_alerts: [],
    };

    const response = await service.sync(sampleDevice, payload);

    expect(response.accepted_sessions).toBe(1);
    expect(response.accepted_limit_alerts).toBe(0);
    expect(response.config_version).toBe(3);
    expect(response.config_snapshot).toBeNull();
    expect(response.other_devices_today_usage).toEqual([]);

    expect(insertedSessionBatches).toHaveLength(1);
    expect(insertedSessionBatches[0][0].windowTitle).toBeNull();
    expect(insertedSessionBatches[0][0].canonicalAppId).toBe(
      "01950000-0000-7000-8000-000000000500",
    );
  });

  it("preserves window_title when capture_window_titles is true and returns config_snapshot when config_version is 0", async () => {
    const insertedSessionBatches: Array<Array<Record<string, unknown>>> = [];

    const tx = {
      select: vi.fn().mockReturnValueOnce(makeQueryResultChain([])),
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockImplementation((rows: Array<Record<string, unknown>>) => {
          insertedSessionBatches.push(rows);
          return {
            onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
          };
        }),
      }),
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue(undefined),
        }),
      }),
    };

    const db = {
      select: vi
        .fn()
        // 1. user_settings
        .mockReturnValueOnce(
          makeQueryResultChain([
            {
              timezone: "America/New_York",
              captureWindowTitles: true,
              afkThresholdSec: 300,
              configVersion: 2,
            },
          ]),
        )
        // 2. user_ignored_identifiers
        .mockReturnValueOnce(
          makeQueryResultChain([
            {
              sourceType: "web_domain",
              rawIdentifier: "example.com",
            },
          ]),
        )
        // 3. usage_limits
        .mockReturnValueOnce(
          makeQueryResultChain([
            {
              id: "01950000-0000-7000-8000-000000000700",
              canonicalAppId: null,
              appGroupId: null,
              rawSourceType: "web_domain",
              rawIdentifier: "youtube.com",
              dailyLimitSec: 1800,
              reminderIntervalSec: 300,
            },
          ]),
        ),
      transaction: vi.fn().mockImplementation(async (cb: (trx: typeof tx) => unknown) => cb(tx)),
      execute: vi.fn().mockResolvedValue({
        rows: [{ limit_id: "01950000-0000-7000-8000-000000000700", accumulated_sec: 420 }],
      }),
    } as unknown as DrizzleDb;

    const service = new SyncService(db);
    const response = await service.sync(sampleDevice, {
      config_version: 0,
      sessions: [
        {
          client_session_id: "01950000-0000-7000-8000-000000000202",
          source_type: "desktop_app",
          raw_identifier: "notepad.exe",
          window_title: "Notes.txt",
          started_at: "2026-12-02T10:00:00.000Z",
          ended_at: "2026-12-02T10:10:00.000Z",
        },
      ],
      limit_alerts: [],
    });

    expect(insertedSessionBatches[0][0].windowTitle).toBe("Notes.txt");
    expect(response.config_version).toBe(2);
    expect(response.config_snapshot).toEqual({
      config_version: 2,
      timezone: "America/New_York",
      capture_window_titles: true,
      effective_afk_threshold_sec: 180,
      ignored_identifiers: [{ source_type: "web_domain", raw_identifier: "example.com" }],
      active_limits: [
        {
          limit_id: "01950000-0000-7000-8000-000000000700",
          label: "youtube.com",
          daily_limit_sec: 1800,
          reminder_interval_sec: 300,
          matched_identifiers: [{ source_type: "web_domain", raw_identifier: "youtube.com" }],
        },
      ],
    });
    expect(response.other_devices_today_usage).toEqual([
      { limit_id: "01950000-0000-7000-8000-000000000700", accumulated_sec: 420 },
    ]);
  });

  it("rejects cross-tenant limit_id references with BadRequestException (400) before inserting alerts", async () => {
    const insertSpy = vi.fn();

    const tx = {
      select: vi.fn().mockReturnValueOnce(makeQueryResultChain([])), // 0 owned limits found
      insert: insertSpy,
      update: vi.fn(),
    };

    const db = {
      select: vi.fn().mockReturnValueOnce(
        makeQueryResultChain([
          {
            timezone: "UTC",
            captureWindowTitles: false,
            afkThresholdSec: 300,
            configVersion: 1,
          },
        ]),
      ),
      transaction: vi.fn().mockImplementation(async (cb: (trx: typeof tx) => unknown) => cb(tx)),
      execute: vi.fn(),
    } as unknown as DrizzleDb;

    const service = new SyncService(db);

    await expect(
      service.sync(sampleDevice, {
        config_version: 1,
        sessions: [],
        limit_alerts: [
          {
            client_event_id: "01950000-0000-7000-8000-000000000301",
            limit_id: "01950000-0000-7000-8000-000000000999",
            event_type: "threshold_reached",
            triggered_at: "2026-12-02T10:30:00.000Z",
            accumulated_sec: 1800,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(insertSpy).not.toHaveBeenCalled();
  });

  it("guards activity_sessions ON CONFLICT DO UPDATE with setWhere and enforces schema PG_INT4_MAX and 24h session span bounds", async () => {
    const onConflictSpy = vi.fn().mockResolvedValue(undefined);
    const tx = {
      select: vi.fn().mockReturnValueOnce(makeQueryResultChain([])),
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({
          onConflictDoUpdate: onConflictSpy,
        }),
      }),
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue(undefined),
        }),
      }),
    };

    const db = {
      select: vi.fn().mockReturnValueOnce(
        makeQueryResultChain([
          {
            timezone: "UTC",
            captureWindowTitles: false,
            afkThresholdSec: 300,
            configVersion: 1,
          },
        ]),
      ),
      transaction: vi.fn().mockImplementation(async (cb: (trx: typeof tx) => unknown) => cb(tx)),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    } as unknown as DrizzleDb;

    const service = new SyncService(db);
    await service.sync(sampleDevice, {
      config_version: 1,
      sessions: [
        {
          client_session_id: "01950000-0000-7000-8000-000000000250",
          source_type: "desktop_app",
          raw_identifier: "code.exe",
          window_title: null,
          started_at: "2026-12-02T10:00:00.000Z",
          ended_at: "2026-12-02T10:05:00.000Z",
        },
      ],
      limit_alerts: [],
    });

    expect(onConflictSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        setWhere: expect.anything(),
      }),
    );

    // PG INT4 upper-bound validation on config_version and accumulated_sec
    expect(
      syncRequestSchema.safeParse({
        config_version: PG_INT4_MAX + 1,
        sessions: [],
        limit_alerts: [],
      }).success,
    ).toBe(false);

    expect(
      syncRequestSchema.safeParse({
        config_version: 1,
        sessions: [],
        limit_alerts: [
          {
            client_event_id: "01950000-0000-7000-8000-000000000302",
            limit_id: "01950000-0000-7000-8000-000000000999",
            event_type: "threshold_reached",
            triggered_at: "2026-12-02T10:30:00.000Z",
            accumulated_sec: PG_INT4_MAX + 1,
          },
        ],
      }).success,
    ).toBe(false);

    // 24h session span bound: exact 86_400s passes, 86_401s fails
    const baseStart = Date.parse("2026-12-02T00:00:00.000Z");
    expect(
      syncSessionItemSchema.safeParse({
        client_session_id: "01950000-0000-7000-8000-000000000251",
        source_type: "desktop_app",
        raw_identifier: "code.exe",
        started_at: new Date(baseStart).toISOString(),
        ended_at: new Date(baseStart + MAX_SESSION_SPAN_SEC * 1000).toISOString(),
      }).success,
    ).toBe(true);

    expect(
      syncSessionItemSchema.safeParse({
        client_session_id: "01950000-0000-7000-8000-000000000252",
        source_type: "desktop_app",
        raw_identifier: "code.exe",
        started_at: new Date(baseStart).toISOString(),
        ended_at: new Date(baseStart + (MAX_SESSION_SPAN_SEC + 1) * 1000).toISOString(),
      }).success,
    ).toBe(false);
  });

  it("rejects alerts targeting a limit scoped to a different device of the same user", async () => {
    const insertSpy = vi.fn();
    // Simulate DB returning 0 rows because the WHERE clause filters out limits scoped to another deviceId
    const tx = {
      select: vi.fn().mockReturnValueOnce(makeQueryResultChain([])),
      insert: insertSpy,
      update: vi.fn(),
    };

    const db = {
      select: vi.fn().mockReturnValueOnce(
        makeQueryResultChain([
          {
            timezone: "UTC",
            captureWindowTitles: false,
            afkThresholdSec: 300,
            configVersion: 1,
          },
        ]),
      ),
      transaction: vi.fn().mockImplementation(async (cb: (trx: typeof tx) => unknown) => cb(tx)),
      execute: vi.fn(),
    } as unknown as DrizzleDb;

    const service = new SyncService(db);

    await expect(
      service.sync(sampleDevice, {
        config_version: 1,
        sessions: [],
        limit_alerts: [
          {
            client_event_id: "01950000-0000-7000-8000-000000000310",
            limit_id: "01950000-0000-7000-8000-000000000888",
            event_type: "reminder_fired",
            triggered_at: "2026-12-02T11:00:00.000Z",
            accumulated_sec: 2400,
          },
        ],
      }),
    ).rejects.toThrow("do not apply to this device");

    expect(insertSpy).not.toHaveBeenCalled();
  });
});
