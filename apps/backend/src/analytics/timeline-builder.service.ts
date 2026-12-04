import { Injectable } from "@nestjs/common";
import type { PlatformType, SourceType } from "../database/schema";
import {
  MICRO_SESSION_THRESHOLD_MS,
  TIMELINE_CHUNK_COALESCE_GAP_MS,
  TIMELINE_MICRO_RECOALESCE_GAP_MS,
} from "./analytics.constants";
import type {
  AnalyticsTargetFilter,
  AnalyticsTimeline,
  AnalyticsTimelineBlock,
  AnalyticsTimelineLane,
} from "./analytics.schemas";
import { matchesTargetFilter, type RhythmSessionRecord } from "./analytics.types";

export interface TimelineBuilderOptions {
  date: string;
  includeMicroSessions: boolean;
  captureWindowTitles: boolean;
  targetFilter: AnalyticsTargetFilter;
}

interface InternalTimelineBlock {
  appKey: string;
  canonicalAppId: string | null;
  label: string;
  iconSlug: string | null;
  sourceType: SourceType;
  rawIdentifier: string;
  windowTitle: string | null;
  groupId: string | null;
  groupName: string;
  groupColor: string;
  startedAtMs: number;
  endedAtMs: number;
}

interface DeviceLaneMeta {
  deviceId: string;
  deviceName: string;
  platform: PlatformType;
  sessions: RhythmSessionRecord[];
}

@Injectable()
export class TimelineBuilderService {
  build(sessions: RhythmSessionRecord[], options: TimelineBuilderOptions): AnalyticsTimeline {
    const laneMap = new Map<string, DeviceLaneMeta>();

    for (const session of sessions) {
      if (session.endedAtMs <= session.startedAtMs) {
        continue;
      }
      if (!matchesTargetFilter(session, options.targetFilter)) {
        continue;
      }

      let lane = laneMap.get(session.deviceId);
      if (!lane) {
        lane = {
          deviceId: session.deviceId,
          deviceName: session.deviceName,
          platform: session.platform,
          sessions: [],
        };
        laneMap.set(session.deviceId, lane);
      }
      lane.sessions.push(session);
    }

    const lanes: AnalyticsTimelineLane[] = [];

    for (const lane of laneMap.values()) {
      const blocks = this.buildLaneBlocks(
        lane.sessions,
        options.includeMicroSessions,
        options.captureWindowTitles,
      );

      if (blocks.length === 0) {
        continue;
      }

      lanes.push({
        device_id: lane.deviceId,
        device_name: lane.deviceName,
        platform: lane.platform,
        blocks,
      });
    }

    lanes.sort(
      (a, b) =>
        a.device_name.localeCompare(b.device_name) || a.device_id.localeCompare(b.device_id),
    );

    return {
      date: options.date,
      include_micro_sessions: options.includeMicroSessions,
      lanes,
    };
  }

  private buildLaneBlocks(
    sessions: RhythmSessionRecord[],
    includeMicroSessions: boolean,
    captureWindowTitles: boolean,
  ): AnalyticsTimelineBlock[] {
    const sorted = [...sessions].sort(
      (a, b) => a.startedAtMs - b.startedAtMs || a.endedAtMs - b.endedAtMs,
    );

    // Pass 1: Coalesce contiguous/overlapping chunks with identical app identity (gap <= 5s)
    const coalesced: InternalTimelineBlock[] = [];
    for (const session of sorted) {
      const appKey = this.buildAppIdentityKey(session);
      const safeWindowTitle = captureWindowTitles ? session.windowTitle : null;
      const prev = coalesced[coalesced.length - 1];

      if (
        prev &&
        prev.appKey === appKey &&
        prev.groupId === session.groupId &&
        session.startedAtMs - prev.endedAtMs <= TIMELINE_CHUNK_COALESCE_GAP_MS
      ) {
        prev.endedAtMs = Math.max(prev.endedAtMs, session.endedAtMs);
        if (prev.windowTitle === null && safeWindowTitle !== null) {
          prev.windowTitle = safeWindowTitle;
        }
      } else {
        coalesced.push({
          appKey,
          canonicalAppId: session.canonicalAppId,
          label: session.canonicalAppName ?? session.rawIdentifier,
          iconSlug: session.iconSlug,
          sourceType: session.sourceType,
          rawIdentifier: session.rawIdentifier,
          windowTitle: safeWindowTitle,
          groupId: session.groupId,
          groupName: session.groupName,
          groupColor: session.groupColor,
          startedAtMs: session.startedAtMs,
          endedAtMs: session.endedAtMs,
        });
      }
    }

    let finalBlocks = coalesced;

    // Pass 2: Collapse < 15s micro-blips and re-coalesce adjacent identical blocks (gap <= 15s)
    if (!includeMicroSessions) {
      const surviving = coalesced.filter(
        (block) => block.endedAtMs - block.startedAtMs >= MICRO_SESSION_THRESHOLD_MS,
      );

      const recoalesced: InternalTimelineBlock[] = [];
      for (const block of surviving) {
        const prev = recoalesced[recoalesced.length - 1];
        if (
          prev &&
          prev.appKey === block.appKey &&
          prev.groupId === block.groupId &&
          block.startedAtMs - prev.endedAtMs <= TIMELINE_MICRO_RECOALESCE_GAP_MS
        ) {
          prev.endedAtMs = Math.max(prev.endedAtMs, block.endedAtMs);
          if (prev.windowTitle === null && block.windowTitle !== null) {
            prev.windowTitle = block.windowTitle;
          }
        } else {
          recoalesced.push({ ...block });
        }
      }

      finalBlocks = recoalesced;
    }

    return finalBlocks.map((block) => ({
      canonical_app_id: block.canonicalAppId,
      label: block.label,
      icon_slug: block.iconSlug,
      source_type: block.sourceType,
      raw_identifier: block.rawIdentifier,
      window_title: captureWindowTitles ? block.windowTitle : null,
      group_id: block.groupId,
      group_name: block.groupName,
      group_color: block.groupColor,
      started_at: new Date(block.startedAtMs).toISOString(),
      ended_at: new Date(block.endedAtMs).toISOString(),
      duration_sec: Math.round((block.endedAtMs - block.startedAtMs) / 1000),
    }));
  }

  private buildAppIdentityKey(session: RhythmSessionRecord): string {
    if (session.canonicalAppId !== null) {
      return `c:${session.canonicalAppId}`;
    }
    return `r:${session.sourceType}:${session.rawIdentifier.toLowerCase()}`;
  }
}
