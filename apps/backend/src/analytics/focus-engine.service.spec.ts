import { describe, expect, it } from "vitest";
import type { RhythmSessionRecord } from "./analytics.types";
import { FocusEngineService } from "./focus-engine.service";

const DEV_GROUP = {
  groupId: "01950000-0000-7000-8000-000000000010",
  groupName: "Development",
  groupColor: "#3B82F6",
  isFocusable: true,
};

const DESIGN_GROUP = {
  groupId: "01950000-0000-7000-8000-000000000011",
  groupName: "Design & Creative",
  groupColor: "#EC4899",
  isFocusable: true,
};

const SOCIAL_GROUP = {
  groupId: "01950000-0000-7000-8000-000000000012",
  groupName: "Social Media",
  groupColor: "#8B5CF6",
  isFocusable: false,
};

const UNCATEGORIZED_GROUP = {
  groupId: null,
  groupName: "Uncategorized",
  groupColor: "#6B7280",
  isFocusable: false,
};

const VSCODE_APP_ID = "01950000-0000-7000-8000-000000000101";
const TERMINAL_APP_ID = "01950000-0000-7000-8000-000000000102";
const SOCIAL_APP_ID = "01950000-0000-7000-8000-000000000103";

const BASE_MS = Date.parse("2026-03-10T10:00:00.000Z");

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
    windowTitle: null,
    ...DEV_GROUP,
    startedAtMs: sec(startSec),
    endedAtMs: sec(endSec),
    ...rest,
  };
}

describe("FocusEngineService", () => {
  const engine = new FocusEngineService();

  it("produces single-device focus blocks and filters out blocks shorter than focusMinBlockSec", () => {
    const sessions = [
      // Qualifying block: 1800s >= 1500s
      makeSession({ startSec: 0, endSec: 1800 }),
      // Idle 600s, then non-qualifying block: 1200s < 1500s
      makeSession({ startSec: 2400, endSec: 3600 }),
    ];

    const result = engine.analyze(sessions, {
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
      targetFilter: { kind: "none" },
    });

    expect(result.focusBlocks).toEqual([
      {
        group_id: DEV_GROUP.groupId,
        group_name: DEV_GROUP.groupName,
        group_color: DEV_GROUP.groupColor,
        started_at: new Date(sec(0)).toISOString(),
        ended_at: new Date(sec(1800)).toISOString(),
        duration_sec: 1800,
      },
    ]);
    expect(result.totalFocusSec).toBe(1800);
    expect(result.longestFocusBlockSec).toBe(1800);
    expect(result.contextSwitches).toBe(0);
  });

  it("bridges idle gaps and foreign-group excursions < focusGraceSec without inflating duration_sec", () => {
    const sessions = [
      // 900s Dev
      makeSession({ startSec: 0, endSec: 900 }),
      // 30s idle gap [900, 930) + 25s Social excursion [930, 955) => 55s < 60s grace!
      makeSession({
        startSec: 930,
        endSec: 955,
        canonicalAppId: SOCIAL_APP_ID,
        canonicalAppName: "SocialApp",
        sourceType: "web_domain",
        rawIdentifier: "social.example",
        ...SOCIAL_GROUP,
      }),
      // 900s Dev [955, 1855)
      makeSession({ startSec: 955, endSec: 1855 }),
    ];

    const result = engine.analyze(sessions, {
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
      targetFilter: { kind: "none" },
    });

    expect(result.focusBlocks).toHaveLength(1);
    expect(result.focusBlocks[0]).toEqual({
      group_id: DEV_GROUP.groupId,
      group_name: DEV_GROUP.groupName,
      group_color: DEV_GROUP.groupColor,
      started_at: new Date(sec(0)).toISOString(),
      ended_at: new Date(sec(1855)).toISOString(),
      // Only active Dev seconds: 900 + 900 = 1800 (excludes 30s idle + 25s Social)
      duration_sec: 1800,
    });
    expect(result.totalFocusSec).toBe(1800);
    expect(result.longestFocusBlockSec).toBe(1800);
    // Social excursion was 25s (>= 15s) -> Dev -> Social -> Dev = 2 context switches
    expect(result.contextSwitches).toBe(2);
  });

  it("closes a focus block at the last active timestamp when an interruption is >= focusGraceSec", () => {
    const sessions = [
      // 1500s Dev [0, 1500)
      makeSession({ startSec: 0, endSec: 1500 }),
      // Exact 60s idle gap [1500, 1560) == focusGraceSec => MUST break!
      makeSession({ startSec: 1560, endSec: 2560 }), // 1000s < 1500s => discarded
    ];

    const result = engine.analyze(sessions, {
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
      targetFilter: { kind: "none" },
    });

    expect(result.focusBlocks).toHaveLength(1);
    expect(result.focusBlocks[0]).toMatchObject({
      started_at: new Date(sec(0)).toISOString(),
      ended_at: new Date(sec(1500)).toISOString(),
      duration_sec: 1500,
    });
  });

  it("handles back-to-back focusable groups without losing seconds on the second group", () => {
    const sessions = [
      makeSession({ startSec: 0, endSec: 1800, ...DEV_GROUP }),
      makeSession({
        startSec: 1800,
        endSec: 3600,
        canonicalAppId: "01950000-0000-7000-8000-000000000199",
        canonicalAppName: "Figma",
        ...DESIGN_GROUP,
      }),
    ];

    const result = engine.analyze(sessions, {
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
      targetFilter: { kind: "none" },
    });

    expect(result.focusBlocks).toHaveLength(2);
    expect(result.focusBlocks[0]).toMatchObject({
      group_id: DEV_GROUP.groupId,
      started_at: new Date(sec(0)).toISOString(),
      ended_at: new Date(sec(1800)).toISOString(),
      duration_sec: 1800,
    });
    expect(result.focusBlocks[1]).toMatchObject({
      group_id: DESIGN_GROUP.groupId,
      started_at: new Date(sec(1800)).toISOString(),
      ended_at: new Date(sec(3600)).toISOString(),
      duration_sec: 1800,
    });
    expect(result.totalFocusSec).toBe(3600);
    expect(result.longestFocusBlockSec).toBe(1800);
    expect(result.contextSwitches).toBe(1);
  });

  it("merges concurrent same-group sessions across devices without double-counting", () => {
    const sessions = [
      // Laptop Dev [0, 1200)
      makeSession({
        deviceId: "01950000-0000-7000-8000-000000000201",
        deviceName: "Laptop",
        startSec: 0,
        endSec: 1200,
      }),
      // Tablet Dev [600, 1800) -> union is [0, 1800) = 1800s (NOT 2400s)
      makeSession({
        deviceId: "01950000-0000-7000-8000-000000000202",
        deviceName: "Tablet",
        platform: "android",
        canonicalAppId: TERMINAL_APP_ID,
        canonicalAppName: "Terminal",
        sourceType: "android_app",
        rawIdentifier: "com.termux",
        startSec: 600,
        endSec: 1800,
      }),
    ];

    const result = engine.analyze(sessions, {
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
      targetFilter: { kind: "none" },
    });

    expect(result.focusBlocks).toHaveLength(1);
    expect(result.focusBlocks[0].duration_sec).toBe(1800);
    expect(result.totalFocusSec).toBe(1800);
    expect(result.contextSwitches).toBe(0);
  });

  it("treats a concurrent foreign group on another device as a distraction that breaks focus when >= grace", () => {
    const sessions = [
      // PC Dev continuously [0, 2400)
      makeSession({
        deviceId: "01950000-0000-7000-8000-000000000201",
        deviceName: "PC",
        startSec: 0,
        endSec: 2400,
      }),
      // Android Social overlaps [1000, 1120) -> 120s >= 60s grace!
      // Splits PC Dev into [0, 1000) (1000s) and [1120, 2400) (1280s) -> NEITHER reaches 1500s!
      makeSession({
        deviceId: "01950000-0000-7000-8000-000000000202",
        deviceName: "Phone",
        platform: "android",
        canonicalAppId: SOCIAL_APP_ID,
        canonicalAppName: "Instagram",
        sourceType: "android_app",
        rawIdentifier: "com.instagram.android",
        ...SOCIAL_GROUP,
        startSec: 1000,
        endSec: 1120,
      }),
    ];

    const result = engine.analyze(sessions, {
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
      targetFilter: { kind: "none" },
    });

    expect(result.focusBlocks).toEqual([]);
    expect(result.totalFocusSec).toBe(0);
    expect(result.longestFocusBlockSec).toBe(0);
    // PC Dev -> Phone Social -> PC Dev = 2 sustained context switches
    expect(result.contextSwitches).toBe(2);
  });

  it("does not manufacture fake focus blocks when a target filter excludes the interrupting app/group", () => {
    const sessions = [
      // Dev [0, 1000)
      makeSession({ startSec: 0, endSec: 1000 }),
      // Social distraction [1000, 1180) (180s >= 60s grace)
      makeSession({
        startSec: 1000,
        endSec: 1180,
        canonicalAppId: SOCIAL_APP_ID,
        canonicalAppName: "Instagram",
        sourceType: "web_domain",
        rawIdentifier: "instagram.com",
        ...SOCIAL_GROUP,
      }),
      // Dev [1180, 2180) (1000s)
      makeSession({ startSec: 1180, endSec: 2180 }),
    ];

    // Filtering by Development group MUST NOT erase the Social interruption and glue 1000s+1000s into 2000s!
    const resultByGroup = engine.analyze(sessions, {
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
      targetFilter: { kind: "group", groupId: DEV_GROUP.groupId },
    });

    expect(resultByGroup.focusBlocks).toEqual([]);
    expect(resultByGroup.totalFocusSec).toBe(0);
    expect(resultByGroup.contextSwitches).toBe(2);
  });

  it("post-filters focus blocks for canonical_app_id and returns empty blocks for uncategorized target", () => {
    const sessions = [
      // Block 1 (Dev): VS Code + Terminal [0, 1800)
      makeSession({ canonicalAppId: VSCODE_APP_ID, startSec: 0, endSec: 900 }),
      makeSession({ canonicalAppId: TERMINAL_APP_ID, startSec: 900, endSec: 1800 }),
      // 120s Uncategorized break
      makeSession({
        canonicalAppId: null,
        canonicalAppName: null,
        iconSlug: null,
        rawIdentifier: "customtool.exe",
        ...UNCATEGORIZED_GROUP,
        startSec: 1800,
        endSec: 1920,
      }),
      // Block 2 (Dev): only Terminal [1920, 3720)
      makeSession({ canonicalAppId: TERMINAL_APP_ID, startSec: 1920, endSec: 3720 }),
    ];

    const vscodeResult = engine.analyze(sessions, {
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
      targetFilter: { kind: "canonical_app", canonicalAppId: VSCODE_APP_ID },
    });

    // Only Block 1 overlapped VS Code
    expect(vscodeResult.focusBlocks).toHaveLength(1);
    expect(vscodeResult.focusBlocks[0].started_at).toBe(new Date(sec(0)).toISOString());
    expect(vscodeResult.totalFocusSec).toBe(1800);

    const uncatResult = engine.analyze(sessions, {
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
      targetFilter: { kind: "uncategorized" },
    });

    expect(uncatResult.focusBlocks).toEqual([]);
    expect(uncatResult.totalFocusSec).toBe(0);
    expect(uncatResult.longestFocusBlockSec).toBe(0);
    // Dev -> Uncategorized (entering) and Uncategorized -> Dev (leaving)
    expect(uncatResult.contextSwitches).toBe(2);
  });

  it("ignores < 15s micro-blips when counting context switches", () => {
    const sessions = [
      makeSession({ startSec: 0, endSec: 600, ...DEV_GROUP }),
      // 10s alt-tab micro-blip to Social -> ignored!
      makeSession({
        startSec: 600,
        endSec: 610,
        canonicalAppId: SOCIAL_APP_ID,
        canonicalAppName: "Social",
        ...SOCIAL_GROUP,
      }),
      makeSession({ startSec: 610, endSec: 1200, ...DEV_GROUP }),
      // 15s exact transition to Uncategorized -> sustained!
      makeSession({
        startSec: 1200,
        endSec: 1215,
        canonicalAppId: null,
        canonicalAppName: null,
        rawIdentifier: "misc.exe",
        ...UNCATEGORIZED_GROUP,
      }),
      makeSession({ startSec: 1215, endSec: 1800, ...DEV_GROUP }),
    ];

    const result = engine.analyze(sessions, {
      focusMinBlockSec: 1500,
      focusGraceSec: 60,
      targetFilter: { kind: "none" },
    });

    // 10s Social micro-blip dropped -> Dev + Dev collapses; only Dev -> Uncategorized -> Dev = 2 switches
    expect(result.contextSwitches).toBe(2);
  });
});
