import { z } from "zod";
import { type PlatformType, SOURCE_TYPES, type SourceType } from "../database/schema";
import {
  DEFAULT_SUMMARY_ITEMS_LIMIT,
  MAX_ANALYTICS_RANGE_DAYS,
  MAX_SUMMARY_ITEMS_LIMIT,
  parseStrictCalendarDateMs,
  PG_INT4_MAX,
} from "./analytics.constants";

const calendarDateSchema = z
  .string({ error: "Date must be a YYYY-MM-DD string" })
  .refine(
    (value) => parseStrictCalendarDateMs(value) !== null,
    "Must be a valid calendar date in YYYY-MM-DD format",
  );

function createQueryBooleanSchema(fieldName: string, defaultValue: boolean) {
  return z
    .enum(["true", "false"], {
      error: `${fieldName} must be "true" or "false"`,
    })
    .transform((value) => value === "true")
    .default(defaultValue);
}

function createQueryIntSchema(fieldName: string, min: number, max: number, defaultValue: number) {
  return z
    .string({ error: `${fieldName} must be an integer string` })
    .regex(/^\d+$/, `${fieldName} must be a non-negative integer`)
    .transform((value) => Number.parseInt(value, 10))
    .pipe(
      z
        .number()
        .int(`${fieldName} must be an integer`)
        .min(min, `${fieldName} must be >= ${min}`)
        .max(max, `${fieldName} must be <= ${max}`),
    )
    .default(defaultValue);
}

const baseAnalyticsFilterFields = {
  from: calendarDateSchema,
  to: calendarDateSchema,
  device_id: z.uuid("device_id must be a valid UUID").optional(),
  group_id: z.uuid("group_id must be a valid UUID").optional(),
  uncategorized: createQueryBooleanSchema("uncategorized", false),
  canonical_app_id: z.uuid("canonical_app_id must be a valid UUID").optional(),
  source_type: z.enum(SOURCE_TYPES).optional(),
  raw_identifier: z
    .string()
    .trim()
    .min(1, "raw_identifier must not be empty")
    .max(512, "raw_identifier must be at most 512 characters")
    .optional(),
};

interface BaseAnalyticsQueryShape {
  from: string;
  to: string;
  device_id?: string;
  group_id?: string;
  uncategorized: boolean;
  canonical_app_id?: string;
  source_type?: SourceType;
  raw_identifier?: string;
}

function validateBaseAnalyticsQuery(query: BaseAnalyticsQueryShape, ctx: z.RefinementCtx): void {
  const fromMs = parseStrictCalendarDateMs(query.from);
  const toMs = parseStrictCalendarDateMs(query.to);

  if (fromMs !== null && toMs !== null) {
    if (fromMs > toMs) {
      ctx.addIssue({
        code: "custom",
        path: ["from"],
        message: "from must be less than or equal to to",
      });
    } else {
      const spanDays = Math.round((toMs - fromMs) / 86_400_000) + 1;
      if (spanDays > MAX_ANALYTICS_RANGE_DAYS) {
        ctx.addIssue({
          code: "custom",
          path: ["to"],
          message: `Date range cannot exceed ${MAX_ANALYTICS_RANGE_DAYS} inclusive days`,
        });
      }
    }
  }

  const hasSourceType = query.source_type !== undefined;
  const hasRawIdentifier = query.raw_identifier !== undefined;

  if (hasSourceType !== hasRawIdentifier) {
    ctx.addIssue({
      code: "custom",
      path: [hasSourceType ? "raw_identifier" : "source_type"],
      message: "source_type and raw_identifier must be provided together",
    });
  }

  const activeTargetCount =
    Number(query.group_id !== undefined) +
    Number(query.uncategorized === true) +
    Number(query.canonical_app_id !== undefined) +
    Number(hasSourceType || hasRawIdentifier);

  if (activeTargetCount > 1) {
    ctx.addIssue({
      code: "custom",
      path: [],
      message:
        "At most one target filter (group_id, uncategorized=true, canonical_app_id, or source_type + raw_identifier) may be specified",
    });
  }
}

export const analyticsSummaryQuerySchema = z
  .object({
    ...baseAnalyticsFilterFields,
    limit: createQueryIntSchema("limit", 1, MAX_SUMMARY_ITEMS_LIMIT, DEFAULT_SUMMARY_ITEMS_LIMIT),
    offset: createQueryIntSchema("offset", 0, PG_INT4_MAX, 0),
    search: z
      .string()
      .trim()
      .max(200, "search must be at most 200 characters")
      .transform((value) => (value.length === 0 ? undefined : value))
      .optional(),
  })
  .strict()
  .superRefine(validateBaseAnalyticsQuery);

export const analyticsRhythmQuerySchema = z
  .object({
    ...baseAnalyticsFilterFields,
    include_micro_sessions: createQueryBooleanSchema("include_micro_sessions", false),
  })
  .strict()
  .superRefine(validateBaseAnalyticsQuery);

export type AnalyticsSummaryQuery = z.output<typeof analyticsSummaryQuerySchema>;
export type AnalyticsRhythmQuery = z.output<typeof analyticsRhythmQuerySchema>;

export type AnalyticsTargetFilter =
  | { kind: "none" }
  | { kind: "group"; groupId: string }
  | { kind: "uncategorized" }
  | { kind: "canonical_app"; canonicalAppId: string }
  | { kind: "raw_identifier"; sourceType: SourceType; rawIdentifier: string };

export function extractTargetFilter(query: BaseAnalyticsQueryShape): AnalyticsTargetFilter {
  if (query.group_id !== undefined) {
    return { kind: "group", groupId: query.group_id };
  }
  if (query.uncategorized) {
    return { kind: "uncategorized" };
  }
  if (query.canonical_app_id !== undefined) {
    return { kind: "canonical_app", canonicalAppId: query.canonical_app_id };
  }
  if (query.source_type !== undefined && query.raw_identifier !== undefined) {
    return {
      kind: "raw_identifier",
      sourceType: query.source_type,
      rawIdentifier: query.raw_identifier.toLowerCase(),
    };
  }
  return { kind: "none" };
}

export interface AnalyticsPreviousPeriod {
  from: string;
  to: string;
  total_active_sec: number;
  delta_sec: number;
  delta_pct: number | null;
}

export interface AnalyticsHourlyPoint {
  hour: number;
  active_sec: number;
}

export interface AnalyticsDailyPoint {
  date: string;
  active_sec: number;
}

export interface AnalyticsGroupSummary {
  group_id: string | null;
  name: string;
  color: string;
  is_focusable: boolean;
  total_sec: number;
  raw_total_sec: number;
  overlap_sec: number;
}

export interface AnalyticsDeviceBreakdown {
  device_id: string;
  device_name: string;
  platform: PlatformType;
  total_sec: number;
}

export interface AnalyticsItemSummary {
  canonical_app_id: string | null;
  label: string;
  icon_slug: string | null;
  source_type: SourceType | null;
  raw_identifier: string | null;
  sources: SourceType[];
  group_id: string | null;
  group_name: string;
  total_sec: number;
  raw_total_sec: number;
  overlap_sec: number;
  by_device: AnalyticsDeviceBreakdown[];
}

export interface AnalyticsSummaryResponse {
  from: string;
  to: string;
  timezone: string;
  total_active_sec: number;
  raw_total_sec: number;
  overlap_sec: number;
  previous_period: AnalyticsPreviousPeriod;
  hourly_breakdown: AnalyticsHourlyPoint[] | null;
  daily_breakdown: AnalyticsDailyPoint[] | null;
  groups: AnalyticsGroupSummary[];
  items: AnalyticsItemSummary[];
  total_items_count: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface AnalyticsFocusBlock {
  group_id: string;
  group_name: string;
  group_color: string;
  started_at: string;
  ended_at: string;
  duration_sec: number;
}

export interface AnalyticsHourlyHeatmapPoint {
  date: string;
  hour: number;
  active_sec: number;
}

export interface AnalyticsTimelineBlock {
  canonical_app_id: string | null;
  label: string;
  icon_slug: string | null;
  source_type: SourceType;
  raw_identifier: string;
  window_title: string | null;
  group_id: string | null;
  group_name: string;
  group_color: string;
  started_at: string;
  ended_at: string;
  duration_sec: number;
}

export interface AnalyticsTimelineLane {
  device_id: string;
  device_name: string;
  platform: PlatformType;
  blocks: AnalyticsTimelineBlock[];
}

export interface AnalyticsTimeline {
  date: string;
  include_micro_sessions: boolean;
  lanes: AnalyticsTimelineLane[];
}

export interface AnalyticsRhythmResponse {
  from: string;
  to: string;
  timezone: string;
  total_focus_sec: number;
  longest_focus_block_sec: number;
  context_switches: number;
  focus_blocks: AnalyticsFocusBlock[];
  hourly_heatmap: AnalyticsHourlyHeatmapPoint[];
  timeline: AnalyticsTimeline | null;
}
