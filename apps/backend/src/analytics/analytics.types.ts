import type { PlatformType, SourceType } from "../database/schema";
import type { AnalyticsTargetFilter } from "./analytics.schemas";

export interface RhythmSessionRecord {
  deviceId: string;
  deviceName: string;
  platform: PlatformType;
  canonicalAppId: string | null;
  canonicalAppName: string | null;
  iconSlug: string | null;
  sourceType: SourceType;
  rawIdentifier: string;
  windowTitle: string | null;
  groupId: string | null;
  groupName: string;
  groupColor: string;
  isFocusable: boolean;
  startedAtMs: number;
  endedAtMs: number;
}

export function matchesTargetFilter(
  session: RhythmSessionRecord,
  targetFilter: AnalyticsTargetFilter,
): boolean {
  switch (targetFilter.kind) {
    case "none":
      return true;
    case "group":
      return session.groupId === targetFilter.groupId;
    case "uncategorized":
      return session.groupId === null;
    case "canonical_app":
      return session.canonicalAppId === targetFilter.canonicalAppId;
    case "raw_identifier":
      return (
        session.sourceType === targetFilter.sourceType &&
        session.rawIdentifier.toLowerCase() === targetFilter.rawIdentifier
      );
  }
}
