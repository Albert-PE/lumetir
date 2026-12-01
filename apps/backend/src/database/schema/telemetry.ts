import { type SQL, sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { canonicalApps } from "./catalog";
import { usageLimits } from "./rules";
import { devices, users } from "./users";

export const LIMIT_ALERT_EVENT_TYPES = ["threshold_reached", "reminder_fired"] as const;
export type LimitAlertEventType = (typeof LIMIT_ALERT_EVENT_TYPES)[number];

export const activitySessions = pgTable(
  "activity_sessions",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    clientSessionId: uuid("client_session_id").notNull(),
    canonicalAppId: uuid("canonical_app_id").references(() => canonicalApps.id, {
      onDelete: "set null",
    }),
    sourceType: text("source_type").notNull(),
    rawIdentifier: text("raw_identifier").notNull(),
    windowTitle: text("window_title"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
    durationSec: integer("duration_sec")
      .generatedAlwaysAs((): SQL => sql`EXTRACT(EPOCH FROM ("ended_at" - "started_at"))::integer`)
      .notNull(),
  },
  (table) => [
    check(
      "activity_sessions_source_type_check",
      sql`${table.sourceType} IN ('desktop_app', 'web_domain', 'android_app')`,
    ),
    check("activity_sessions_time_range_check", sql`${table.endedAt} > ${table.startedAt}`),
    unique("activity_sessions_device_client_session_unique").on(
      table.deviceId,
      table.clientSessionId,
    ),
    index("activity_sessions_user_started_at_idx").on(table.userId, table.startedAt),
    index("activity_sessions_user_app_started_at_idx").on(
      table.userId,
      table.canonicalAppId,
      table.startedAt,
    ),
  ],
);

export const limitAlertEvents = pgTable(
  "limit_alert_events",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    limitId: uuid("limit_id")
      .notNull()
      .references(() => usageLimits.id, { onDelete: "cascade" }),
    clientEventId: uuid("client_event_id").notNull(),
    eventType: text("event_type").notNull(),
    triggeredAt: timestamp("triggered_at", { withTimezone: true }).notNull(),
    accumulatedSec: integer("accumulated_sec").notNull(),
  },
  (table) => [
    check(
      "limit_alert_events_event_type_check",
      sql`${table.eventType} IN ('threshold_reached', 'reminder_fired')`,
    ),
    check("limit_alert_events_accumulated_sec_check", sql`${table.accumulatedSec} >= 0`),
    unique("limit_alert_events_device_client_event_unique").on(table.deviceId, table.clientEventId),
    index("limit_alert_events_user_triggered_at_idx").on(table.userId, table.triggeredAt),
  ],
);
