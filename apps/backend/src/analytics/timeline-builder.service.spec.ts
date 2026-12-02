import { describe, expect, it } from "vitest";
import type { RhythmSessionRecord } from "./analytics.types";
import { TimelineBuilderService } from "./timeline-builder.service";

const DEV_GROUP = {
  groupId: "01950000-0000-7000-8000-000000000010",
  groupName: "Development",
  groupColor: "#3B82F6",
  isFocusable: true,
};

const SOCIAL_GROUP = {
  groupId: "01950000-0000-7000-8000-000000000012",
  groupName: "Social Media",
  groupColor: "#8B5CF6",
  isFocusable: false,
};

const VSCODE_APP_ID = "01950000-0000-7000-8000-000000000101";
const SLACK_APP_ID = "01950000-0000-7000-8000-000000000102";

const BASE_MS = Date.parse("2026-03-10T09:00:00.000Z");

function sec(offsetSec: number): number {
  return BASE_MS + offsetSec * 1000;
}

function makeSession(
  overrides: Partial<RhythmSessionRecord> & { startSec: number; endSec: number },
): RhythmSessionRecord {
  const { startSec, endSec, ...rest } = overrides;
  return {
    deviceId: "01950000-0000-7000-8000-000000000201",
    deviceName: "Workstation",
    platform: "windows",
    canonicalAppId: VSCODE_APP_ID,
    canonicalAppName: "Visual Studio Code",
    iconSlug: "visual-studio-code",
    sourceType: "desktop_app",
    rawIdentifier: "code.exe",
    windowTitle: "analytics.service.ts - VS Code",
    ...DEV_GROUP,
    startedAtMs: sec(startSec),
    endedAtMs: sec(endSec),
    ...rest,
  };
}

describe("TimelineBuilderService", () => {
  const builder = new TimelineBuilderService();

  it("coalesces contiguous 60-minute agent chunks and overlapping same-app sessions (gap <= 5s)", () => {
    const sessions = [
      // Chunk 1: 60 minutes [0, 3600)
      makeSession({ startSec: 0, endSec: 3600 }),
      // Chunk 2: 2s boundary gap [3602, 7202) -> merges into single 7202s block
      makeSession({ startSec: 3602, endSec: 7202 }),
      // Overlapping duplicate chunk [7190, 7500) -> extends end to 7500
      makeSession({ startSec: 7190, endSec: 7500 }),
    ];

    const timeline = builder.build(sessions, {
      date: "2026-03-10",
      includeMicroSessions: false,
      captureWindowTitles: true,
      targetFilter: { kind: "none" },
    });

    expect(timeline.date).toBe("2026-03-10");
    expect(timeline.include_micro_sessions).toBe(false);
    expect(timeline.lanes).toHaveLength(1);
    expect(timeline.lanes[0].blocks).toHaveLength(1);
    expect(timeline.lanes[0].blocks[0]).toMatchObject({
      canonical_app_id: VSCODE_APP_ID,
      label: "Visual Studio Code",
      started_at: new Date(sec(0)).toISOString(),
      ended_at: new Date(sec(7500)).toISOString(),
      duration_sec: 7500,
      window_title: "analytics.service.ts - VS Code",
    });
  });

  it("drops < 15s micro-blips and re-coalesces adjacent same-app blocks without bridging long AFK gaps", () => {
    const sessions = [
      // VS Code [0, 600)
      makeSession({ startSec: 0, endSec: 600 }),
      // 8s micro-blip in another app [600, 608) -> dropped when includeMicroSessions=false
      makeSession({
        startSec: 600,
        endSec: 608,
        canonicalAppId: SLACK_APP_ID,
        canonicalAppName: "Slack",
        iconSlug: "slack",
        rawIdentifier: "slack.exe",
        windowTitle: "#general - Slack",
        ...SOCIAL_GROUP,
      }),
      // VS Code resumes at 608..1200 (gap after drop = 8s <= 15s -> re-coalesces to [0, 1200))
      makeSession({ startSec: 608, endSec: 1200 }),
      // Long 5-minute AFK gap [1200, 1500) -> MUST NOT re-coalesce!
      makeSession({ startSec: 1500, endSec: 2100 }),
    ];

    const collapsed = builder.build(sessions, {
      date: "2026-03-10",
      includeMicroSessions: false,
      captureWindowTitles: true,
      targetFilter: { kind: "none" },
    });

    expect(collapsed.lanes).toHaveLength(1);
    expect(collapsed.lanes[0].blocks).toHaveLength(2);
    expect(collapsed.lanes[0].blocks[0]).toMatchObject({
      label: "Visual Studio Code",
      started_at: new Date(sec(0)).toISOString(),
      ended_at: new Date(sec(1200)).toISOString(),
      duration_sec: 1200,
    });
    expect(collapsed.lanes[0].blocks[1]).toMatchObject({
      label: "Visual Studio Code",
      started_at: new Date(sec(1500)).toISOString(),
      ended_at: new Date(sec(2100)).toISOString(),
      duration_sec: 600,
    });

    // With includeMicroSessions=true, the 8s micro-blip is preserved and blocks stay split
    const raw = builder.build(sessions, {
      date: "2026-03-10",
      includeMicroSessions: true,
      captureWindowTitles: true,
      targetFilter: { kind: "none" },
    });

    expect(raw.include_micro_sessions).toBe(true);
    expect(raw.lanes[0].blocks).toHaveLength(4);
    expect(raw.lanes[0].blocks[1]).toMatchObject({
      label: "Slack",
      duration_sec: 8,
    });
  });

  it("enforces privacy by forcing window_title to null whenever captureWindowTitles is false", () => {
    const sessions = [
      makeSession({
        startSec: 0,
        endSec: 300,
        windowTitle: "Top Secret Strategy.docx",
      }),
    ];

    const hidden = builder.build(sessions, {
      date: "2026-03-10",
      includeMicroSessions: false,
      captureWindowTitles: false,
      targetFilter: { kind: "none" },
    });

    expect(hidden.lanes[0].blocks[0].window_title).toBeNull();
  });

  it("separates multi-device lanes, omits empty lanes, and sorts lanes by device_name ASC, device_id ASC", () => {
    const sessions = [
      // Device Z: valid 300s block
      makeSession({
        deviceId: "01950000-0000-7000-8000-000000000203",
        deviceName: "Zephyr-Laptop",
        platform: "windows",
        startSec: 0,
        endSec: 300,
      }),
      // Device A: valid 300s block
      makeSession({
        deviceId: "01950000-0000-7000-8000-000000000201",
        deviceName: "Android-Phone",
        platform: "android",
        sourceType: "android_app",
        rawIdentifier: "com.github.android",
        startSec: 100,
        endSec: 400,
      }),
      // Device B: only a 5s micro-blip -> lane becomes empty after Pass 2 and MUST be omitted
      makeSession({
        deviceId: "01950000-0000-7000-8000-000000000202",
        deviceName: "Brief-Tablet",
        platform: "android",
        startSec: 500,
        endSec: 505,
      }),
    ];

    const timeline = builder.build(sessions, {
      date: "2026-03-10",
      includeMicroSessions: false,
      captureWindowTitles: false,
      targetFilter: { kind: "none" },
    });

    expect(timeline.lanes.map((lane) => lane.device_name)).toEqual([
      "Android-Phone",
      "Zephyr-Laptop",
    ]);
  });
});
