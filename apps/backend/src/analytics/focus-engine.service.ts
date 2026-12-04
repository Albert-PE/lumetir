import { Injectable } from "@nestjs/common";
import { MICRO_SESSION_THRESHOLD_MS, TIMELINE_CHUNK_COALESCE_GAP_MS } from "./analytics.constants";
import type { AnalyticsFocusBlock, AnalyticsTargetFilter } from "./analytics.schemas";
import { matchesTargetFilter, type RhythmSessionRecord } from "./analytics.types";

const UNCATEGORIZED_GROUP_KEY = "__uncategorized__";

export interface FocusEngineOptions {
  focusMinBlockSec: number;
  focusGraceSec: number;
  targetFilter: AnalyticsTargetFilter;
}

export interface FocusEngineResult {
  focusBlocks: AnalyticsFocusBlock[];
  totalFocusSec: number;
  longestFocusBlockSec: number;
  contextSwitches: number;
}

interface SweepEvent {
  timeMs: number;
  /** 0 = end, 1 = start (ends are processed before starts at identical timestamps) */
  order: 0 | 1;
  sessionIdx: number;
}

interface FocusGroupMeta {
  groupId: string;
  groupName: string;
  groupColor: string;
}

interface FocusTimelineSegment {
  startMs: number;
  endMs: number;
  focusGroup: FocusGroupMeta | null;
}

interface NonIdleSlice {
  startMs: number;
  endMs: number;
  groupKey: string;
  matchesTarget: boolean;
}

interface InternalFocusBlock {
  groupId: string;
  groupName: string;
  groupColor: string;
  startedAtMs: number;
  endedAtMs: number;
  durationSec: number;
}

interface OpenFocusBlock {
  groupId: string;
  groupName: string;
  groupColor: string;
  startedAtMs: number;
  lastActiveEndMs: number;
  activeMs: number;
}

interface SustainedGroupRun {
  groupKey: string;
  endMs: number;
  activeMs: number;
  matchesTarget: boolean;
}

@Injectable()
export class FocusEngineService {
  analyze(sessions: RhythmSessionRecord[], options: FocusEngineOptions): FocusEngineResult {
    const validSessions = sessions.filter((session) => session.endedAtMs > session.startedAtMs);
    if (validSessions.length === 0) {
      return {
        focusBlocks: [],
        totalFocusSec: 0,
        longestFocusBlockSec: 0,
        contextSwitches: 0,
      };
    }

    const { focusSegments, nonIdleSlices } = this.linearizeSessions(
      validSessions,
      options.targetFilter,
    );

    const allFocusBlocks = this.extractFocusBlocks(
      focusSegments,
      options.focusMinBlockSec,
      options.focusGraceSec,
    );

    const filteredBlocks = this.filterFocusBlocks(
      allFocusBlocks,
      validSessions,
      options.targetFilter,
    );

    const focusBlocks: AnalyticsFocusBlock[] = filteredBlocks.map((block) => ({
      group_id: block.groupId,
      group_name: block.groupName,
      group_color: block.groupColor,
      started_at: new Date(block.startedAtMs).toISOString(),
      ended_at: new Date(block.endedAtMs).toISOString(),
      duration_sec: block.durationSec,
    }));

    let totalFocusSec = 0;
    let longestFocusBlockSec = 0;
    for (const block of focusBlocks) {
      totalFocusSec += block.duration_sec;
      if (block.duration_sec > longestFocusBlockSec) {
        longestFocusBlockSec = block.duration_sec;
      }
    }

    const contextSwitches = this.computeContextSwitches(nonIdleSlices, options.targetFilter);

    return {
      focusBlocks,
      totalFocusSec,
      longestFocusBlockSec,
      contextSwitches,
    };
  }

  private linearizeSessions(
    sessions: RhythmSessionRecord[],
    targetFilter: AnalyticsTargetFilter,
  ): { focusSegments: FocusTimelineSegment[]; nonIdleSlices: NonIdleSlice[] } {
    const events: SweepEvent[] = [];
    for (let idx = 0; idx < sessions.length; idx += 1) {
      const session = sessions[idx];
      events.push({ timeMs: session.startedAtMs, order: 1, sessionIdx: idx });
      events.push({ timeMs: session.endedAtMs, order: 0, sessionIdx: idx });
    }

    events.sort((a, b) => a.timeMs - b.timeMs || a.order - b.order);

    const activeIndices = new Set<number>();
    const focusSegments: FocusTimelineSegment[] = [];
    const nonIdleSlices: NonIdleSlice[] = [];

    let eventCursor = 0;
    while (eventCursor < events.length) {
      const currentTimeMs = events[eventCursor].timeMs;

      while (eventCursor < events.length && events[eventCursor].timeMs === currentTimeMs) {
        const event = events[eventCursor];
        if (event.order === 0) {
          activeIndices.delete(event.sessionIdx);
        } else {
          activeIndices.add(event.sessionIdx);
        }
        eventCursor += 1;
      }

      if (eventCursor >= events.length) {
        break;
      }

      const nextTimeMs = events[eventCursor].timeMs;
      if (nextTimeMs <= currentTimeMs) {
        continue;
      }

      if (activeIndices.size === 0) {
        this.appendFocusSegment(focusSegments, currentTimeMs, nextTimeMs, null);
        continue;
      }

      let singleGroupKey: string | null = null;
      let hasMultipleGroups = false;
      let sampleSession: RhythmSessionRecord | null = null;
      let foregroundSession: RhythmSessionRecord | null = null;

      for (const idx of activeIndices) {
        const session = sessions[idx];
        const groupKey = session.groupId ?? UNCATEGORIZED_GROUP_KEY;

        if (singleGroupKey === null) {
          singleGroupKey = groupKey;
          sampleSession = session;
        } else if (singleGroupKey !== groupKey) {
          hasMultipleGroups = true;
        }

        if (
          foregroundSession === null ||
          this.compareForegroundPriority(session, foregroundSession) < 0
        ) {
          foregroundSession = session;
        }
      }

      const focusGroup: FocusGroupMeta | null =
        !hasMultipleGroups &&
        sampleSession !== null &&
        sampleSession.groupId !== null &&
        sampleSession.isFocusable
          ? {
              groupId: sampleSession.groupId,
              groupName: sampleSession.groupName,
              groupColor: sampleSession.groupColor,
            }
          : null;

      this.appendFocusSegment(focusSegments, currentTimeMs, nextTimeMs, focusGroup);

      if (foregroundSession !== null) {
        const fgGroupKey = foregroundSession.groupId ?? UNCATEGORIZED_GROUP_KEY;
        const fgMatchesTarget = this.doesForegroundGroupMatchTarget(
          activeIndices,
          sessions,
          fgGroupKey,
          targetFilter,
        );

        nonIdleSlices.push({
          startMs: currentTimeMs,
          endMs: nextTimeMs,
          groupKey: fgGroupKey,
          matchesTarget: fgMatchesTarget,
        });
      }
    }

    return { focusSegments, nonIdleSlices };
  }

  private appendFocusSegment(
    segments: FocusTimelineSegment[],
    startMs: number,
    endMs: number,
    focusGroup: FocusGroupMeta | null,
  ): void {
    const prev = segments[segments.length - 1];
    if (
      prev &&
      prev.endMs === startMs &&
      (prev.focusGroup?.groupId ?? null) === (focusGroup?.groupId ?? null)
    ) {
      prev.endMs = endMs;
      return;
    }

    segments.push({ startMs, endMs, focusGroup });
  }

  /**
   * Returns negative if `candidate` has higher foreground precedence than `current`
   * during overlapping multi-device activity:
   * 1. Most recently started session (newly grabbed attention)
   * 2. Non-focusable session before focusable session (distraction takes precedence on tie)
   * 3. Deterministic group key and device ID tie-break
   */
  private compareForegroundPriority(
    candidate: RhythmSessionRecord,
    current: RhythmSessionRecord,
  ): number {
    if (candidate.startedAtMs !== current.startedAtMs) {
      return current.startedAtMs - candidate.startedAtMs;
    }
    if (candidate.isFocusable !== current.isFocusable) {
      return candidate.isFocusable ? 1 : -1;
    }
    const candidateGroupKey = candidate.groupId ?? UNCATEGORIZED_GROUP_KEY;
    const currentGroupKey = current.groupId ?? UNCATEGORIZED_GROUP_KEY;
    const groupCmp = candidateGroupKey.localeCompare(currentGroupKey);
    if (groupCmp !== 0) {
      return groupCmp;
    }
    return candidate.deviceId.localeCompare(current.deviceId);
  }

  private doesForegroundGroupMatchTarget(
    activeIndices: Set<number>,
    sessions: RhythmSessionRecord[],
    fgGroupKey: string,
    targetFilter: AnalyticsTargetFilter,
  ): boolean {
    if (targetFilter.kind === "none") {
      return true;
    }
    if (targetFilter.kind === "group") {
      return fgGroupKey === targetFilter.groupId;
    }
    if (targetFilter.kind === "uncategorized") {
      return fgGroupKey === UNCATEGORIZED_GROUP_KEY;
    }

    for (const idx of activeIndices) {
      const session = sessions[idx];
      const sessionGroupKey = session.groupId ?? UNCATEGORIZED_GROUP_KEY;
      if (sessionGroupKey === fgGroupKey && matchesTargetFilter(session, targetFilter)) {
        return true;
      }
    }
    return false;
  }

  private extractFocusBlocks(
    segments: FocusTimelineSegment[],
    focusMinBlockSec: number,
    focusGraceSec: number,
  ): InternalFocusBlock[] {
    const blocks: InternalFocusBlock[] = [];
    const focusGraceMs = Math.max(0, focusGraceSec) * 1000;

    let openBlock: OpenFocusBlock | null = null;
    let excursionStartIdx: number | null = null;
    let excursionMs = 0;

    const finalizeBlock = (block: OpenFocusBlock): void => {
      const durationSec = Math.round(block.activeMs / 1000);
      if (durationSec >= focusMinBlockSec) {
        blocks.push({
          groupId: block.groupId,
          groupName: block.groupName,
          groupColor: block.groupColor,
          startedAtMs: block.startedAtMs,
          endedAtMs: block.lastActiveEndMs,
          durationSec,
        });
      }
    };

    let idx = 0;
    while (idx < segments.length || openBlock !== null) {
      if (idx >= segments.length) {
        if (openBlock !== null) {
          finalizeBlock(openBlock);
          openBlock = null;
        }
        if (excursionStartIdx !== null) {
          idx = excursionStartIdx;
          excursionStartIdx = null;
          excursionMs = 0;
          continue;
        }
        break;
      }

      const segment = segments[idx];
      const segmentDurationMs = segment.endMs - segment.startMs;

      if (openBlock === null) {
        if (segment.focusGroup !== null) {
          openBlock = {
            groupId: segment.focusGroup.groupId,
            groupName: segment.focusGroup.groupName,
            groupColor: segment.focusGroup.groupColor,
            startedAtMs: segment.startMs,
            lastActiveEndMs: segment.endMs,
            activeMs: segmentDurationMs,
          };
          excursionStartIdx = null;
          excursionMs = 0;
        }
        idx += 1;
        continue;
      }

      if (segment.focusGroup !== null && segment.focusGroup.groupId === openBlock.groupId) {
        openBlock.activeMs += segmentDurationMs;
        openBlock.lastActiveEndMs = segment.endMs;
        excursionStartIdx = null;
        excursionMs = 0;
        idx += 1;
        continue;
      }

      if (excursionStartIdx === null) {
        excursionStartIdx = idx;
      }
      excursionMs += segmentDurationMs;

      if (excursionMs >= focusGraceMs) {
        finalizeBlock(openBlock);
        const replayIdx = excursionStartIdx;
        openBlock = null;
        excursionStartIdx = null;
        excursionMs = 0;
        idx = replayIdx;
        continue;
      }

      idx += 1;
    }

    return blocks;
  }

  private filterFocusBlocks(
    blocks: InternalFocusBlock[],
    sessions: RhythmSessionRecord[],
    targetFilter: AnalyticsTargetFilter,
  ): InternalFocusBlock[] {
    switch (targetFilter.kind) {
      case "none":
        return blocks;
      case "group":
        return blocks.filter((block) => block.groupId === targetFilter.groupId);
      case "uncategorized":
        return [];
      case "canonical_app":
      case "raw_identifier": {
        const matchingSessions = sessions.filter((session) =>
          matchesTargetFilter(session, targetFilter),
        );
        if (matchingSessions.length === 0) {
          return [];
        }
        return blocks.filter((block) =>
          matchingSessions.some(
            (session) =>
              session.groupId === block.groupId &&
              session.startedAtMs < block.endedAtMs &&
              session.endedAtMs > block.startedAtMs,
          ),
        );
      }
    }
  }

  private computeContextSwitches(
    nonIdleSlices: NonIdleSlice[],
    targetFilter: AnalyticsTargetFilter,
  ): number {
    if (nonIdleSlices.length <= 1) {
      return 0;
    }

    // Step 1: Merge contiguous slices of the same group (bridging <= 5s agent chunk boundaries)
    const runs: SustainedGroupRun[] = [];
    for (const slice of nonIdleSlices) {
      const durationMs = slice.endMs - slice.startMs;
      const prev = runs[runs.length - 1];
      if (
        prev &&
        prev.groupKey === slice.groupKey &&
        slice.startMs - prev.endMs <= TIMELINE_CHUNK_COALESCE_GAP_MS
      ) {
        prev.endMs = slice.endMs;
        prev.activeMs += durationMs;
        prev.matchesTarget = prev.matchesTarget || slice.matchesTarget;
      } else {
        runs.push({
          groupKey: slice.groupKey,
          endMs: slice.endMs,
          activeMs: durationMs,
          matchesTarget: slice.matchesTarget,
        });
      }
    }

    // Step 2: Drop < 15s micro-blips (alt-tab noise)
    const sustainedRuns = runs.filter((run) => run.activeMs >= MICRO_SESSION_THRESHOLD_MS);
    if (sustainedRuns.length <= 1) {
      return 0;
    }

    // Step 3: Collapse consecutive surviving runs that now share the same effective group
    const collapsedRuns: SustainedGroupRun[] = [];
    for (const run of sustainedRuns) {
      const prev = collapsedRuns[collapsedRuns.length - 1];
      if (prev && prev.groupKey === run.groupKey) {
        prev.endMs = run.endMs;
        prev.activeMs += run.activeMs;
        prev.matchesTarget = prev.matchesTarget || run.matchesTarget;
      } else {
        collapsedRuns.push({ ...run });
      }
    }

    if (collapsedRuns.length <= 1) {
      return 0;
    }

    // Step 4: Count sustained group transitions
    let switches = 0;
    for (let i = 1; i < collapsedRuns.length; i += 1) {
      const previous = collapsedRuns[i - 1];
      const current = collapsedRuns[i];
      if (targetFilter.kind === "none" || previous.matchesTarget || current.matchesTarget) {
        switches += 1;
      }
    }

    return switches;
  }
}
