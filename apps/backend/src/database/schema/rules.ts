import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appGroups, canonicalApps } from "./catalog";
import { devices, users } from "./users";

export const GOAL_PERIOD_TYPES = ["daily", "weekly", "monthly"] as const;
export type GoalPeriodType = (typeof GOAL_PERIOD_TYPES)[number];

export const userAppGroupOverrides = pgTable(
  "user_app_group_overrides",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").references(() => devices.id, { onDelete: "cascade" }),
    canonicalAppId: uuid("canonical_app_id").references(() => canonicalApps.id, {
      onDelete: "cascade",
    }),
    rawSourceType: text("raw_source_type"),
    rawIdentifier: text("raw_identifier"),
    appGroupId: uuid("app_group_id")
      .notNull()
      .references(() => appGroups.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "user_app_group_overrides_raw_source_type_check",
      sql`${table.rawSourceType} IS NULL OR ${table.rawSourceType} IN ('desktop_app', 'web_domain', 'android_app')`,
    ),
    check(
      "user_app_group_overrides_arc_target_check",
      sql`((${table.canonicalAppId} IS NOT NULL AND ${table.rawSourceType} IS NULL AND ${table.rawIdentifier} IS NULL) OR (${table.canonicalAppId} IS NULL AND ${table.rawSourceType} IS NOT NULL AND ${table.rawIdentifier} IS NOT NULL))`,
    ),
    unique("user_app_group_overrides_unique")
      .on(
        table.userId,
        table.deviceId,
        table.canonicalAppId,
        table.rawSourceType,
        table.rawIdentifier,
      )
      .nullsNotDistinct(),
  ],
);

export const goals = pgTable(
  "goals",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").references(() => devices.id, { onDelete: "cascade" }),
    goalSeriesId: uuid("goal_series_id").notNull(),
    canonicalAppId: uuid("canonical_app_id").references(() => canonicalApps.id, {
      onDelete: "cascade",
    }),
    appGroupId: uuid("app_group_id").references(() => appGroups.id, { onDelete: "cascade" }),
    rawSourceType: text("raw_source_type"),
    rawIdentifier: text("raw_identifier"),
    periodType: text("period_type").notNull(),
    targetSec: integer("target_sec").notNull(),
    effectiveFrom: date("effective_from").notNull(),
    effectiveTo: date("effective_to"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "goals_raw_source_type_check",
      sql`${table.rawSourceType} IS NULL OR ${table.rawSourceType} IN ('desktop_app', 'web_domain', 'android_app')`,
    ),
    check("goals_period_type_check", sql`${table.periodType} IN ('daily', 'weekly', 'monthly')`),
    check("goals_target_sec_check", sql`${table.targetSec} > 0`),
    check(
      "goals_effective_dates_check",
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} >= ${table.effectiveFrom}`,
    ),
    check(
      "goals_arc_target_check",
      sql`(((CASE WHEN ${table.canonicalAppId} IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN ${table.appGroupId} IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN ${table.rawSourceType} IS NOT NULL AND ${table.rawIdentifier} IS NOT NULL THEN 1 ELSE 0 END)) = 1 AND ((${table.rawSourceType} IS NULL) = (${table.rawIdentifier} IS NULL)))`,
    ),
    // Note: PostgreSQL 15+ NULLS NOT DISTINCT is enforced in drizzle/0000_initial_schema.sql
    // because Drizzle's IndexBuilder does not yet expose .nullsNotDistinct() for partial indexes.
    uniqueIndex("goals_active_target_unique")
      .on(
        table.userId,
        table.deviceId,
        table.canonicalAppId,
        table.appGroupId,
        table.rawSourceType,
        table.rawIdentifier,
        table.periodType,
      )
      .where(sql`${table.effectiveTo} IS NULL`),
    index("goals_user_effective_idx").on(table.userId, table.effectiveFrom, table.effectiveTo),
    index("goals_series_idx").on(table.goalSeriesId),
  ],
);

export const usageLimits = pgTable(
  "usage_limits",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").references(() => devices.id, { onDelete: "cascade" }),
    canonicalAppId: uuid("canonical_app_id").references(() => canonicalApps.id, {
      onDelete: "cascade",
    }),
    appGroupId: uuid("app_group_id").references(() => appGroups.id, { onDelete: "cascade" }),
    rawSourceType: text("raw_source_type"),
    rawIdentifier: text("raw_identifier"),
    dailyLimitSec: integer("daily_limit_sec").notNull(),
    reminderIntervalSec: integer("reminder_interval_sec"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "usage_limits_raw_source_type_check",
      sql`${table.rawSourceType} IS NULL OR ${table.rawSourceType} IN ('desktop_app', 'web_domain', 'android_app')`,
    ),
    check("usage_limits_daily_limit_sec_check", sql`${table.dailyLimitSec} > 0`),
    check(
      "usage_limits_reminder_interval_sec_check",
      sql`${table.reminderIntervalSec} IS NULL OR ${table.reminderIntervalSec} > 0`,
    ),
    check(
      "usage_limits_arc_target_check",
      sql`(((CASE WHEN ${table.canonicalAppId} IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN ${table.appGroupId} IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN ${table.rawSourceType} IS NOT NULL AND ${table.rawIdentifier} IS NOT NULL THEN 1 ELSE 0 END)) = 1 AND ((${table.rawSourceType} IS NULL) = (${table.rawIdentifier} IS NULL)))`,
    ),
    unique("usage_limits_target_unique")
      .on(
        table.userId,
        table.deviceId,
        table.canonicalAppId,
        table.appGroupId,
        table.rawSourceType,
        table.rawIdentifier,
      )
      .nullsNotDistinct(),
  ],
);

export const userIgnoredIdentifiers = pgTable(
  "user_ignored_identifiers",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").references(() => devices.id, { onDelete: "cascade" }),
    sourceType: text("source_type").notNull(),
    rawIdentifier: text("raw_identifier").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "user_ignored_identifiers_source_type_check",
      sql`${table.sourceType} IN ('desktop_app', 'web_domain', 'android_app')`,
    ),
    unique("user_ignored_identifiers_unique")
      .on(table.userId, table.deviceId, table.sourceType, table.rawIdentifier)
      .nullsNotDistinct(),
  ],
);
