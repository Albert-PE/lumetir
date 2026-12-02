import { z } from "zod";
import { LIMIT_ALERT_EVENT_TYPES, SOURCE_TYPES, type SourceType } from "../database/schema";

export const PG_INT4_MAX = 2_147_483_647;
export const MAX_SESSION_SPAN_SEC = 86_400;

const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const syncSessionItemSchema = z
  .object({
    client_session_id: z.uuid("client_session_id must be a valid UUID"),
    source_type: z.enum(SOURCE_TYPES),
    raw_identifier: z
      .string()
      .trim()
      .min(1, "raw_identifier must not be empty")
      .max(255, "raw_identifier must be at most 255 characters"),
    window_title: z
      .string()
      .max(512, "window_title must be at most 512 characters")
      .nullable()
      .optional()
      .default(null),
    started_at: isoDateTimeSchema,
    ended_at: isoDateTimeSchema,
  })
  .strict()
  .superRefine((item, ctx) => {
    const startMs = Date.parse(item.started_at);
    const endMs = Date.parse(item.ended_at);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
      ctx.addIssue({
        code: "custom",
        path: ["ended_at"],
        message: "ended_at must be strictly later than started_at",
      });
      return;
    }

    if ((endMs - startMs) / 1000 > MAX_SESSION_SPAN_SEC) {
      ctx.addIssue({
        code: "custom",
        path: ["ended_at"],
        message: `session duration cannot exceed ${MAX_SESSION_SPAN_SEC} seconds`,
      });
    }
  });

export const syncLimitAlertItemSchema = z
  .object({
    client_event_id: z.uuid("client_event_id must be a valid UUID"),
    limit_id: z.uuid("limit_id must be a valid UUID"),
    event_type: z.enum(LIMIT_ALERT_EVENT_TYPES),
    triggered_at: isoDateTimeSchema,
    accumulated_sec: z
      .number()
      .int("accumulated_sec must be an integer")
      .min(0, "accumulated_sec must be >= 0")
      .max(PG_INT4_MAX, `accumulated_sec must be <= ${PG_INT4_MAX}`),
  })
  .strict();

export const syncRequestSchema = z
  .object({
    config_version: z
      .number()
      .int("config_version must be an integer")
      .min(0, "config_version must be >= 0")
      .max(PG_INT4_MAX, `config_version must be <= ${PG_INT4_MAX}`),
    sessions: z.array(syncSessionItemSchema).max(500, "sessions batch cannot exceed 500 items"),
    limit_alerts: z
      .array(syncLimitAlertItemSchema)
      .max(200, "limit_alerts batch cannot exceed 200 items"),
  })
  .strict();

export type SyncSessionItem = z.infer<typeof syncSessionItemSchema>;
export type SyncLimitAlertItem = z.infer<typeof syncLimitAlertItemSchema>;
export type SyncRequest = z.infer<typeof syncRequestSchema>;

export interface IdentifierMatcher {
  source_type: SourceType;
  raw_identifier: string;
}

export interface ActiveLimitSnapshot {
  limit_id: string;
  label: string;
  daily_limit_sec: number;
  reminder_interval_sec: number | null;
  matched_identifiers: IdentifierMatcher[];
}

export interface DeviceConfigSnapshot {
  config_version: number;
  timezone: string;
  capture_window_titles: boolean;
  effective_afk_threshold_sec: number;
  ignored_identifiers: IdentifierMatcher[];
  active_limits: ActiveLimitSnapshot[];
}

export interface OtherDeviceUsageItem {
  limit_id: string;
  accumulated_sec: number;
}

export interface SyncResponse {
  accepted_sessions: number;
  accepted_limit_alerts: number;
  server_time: string;
  config_version: number;
  config_snapshot: DeviceConfigSnapshot | null;
  other_devices_today_usage: OtherDeviceUsageItem[];
}
