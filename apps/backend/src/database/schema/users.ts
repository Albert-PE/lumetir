import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const PLATFORM_TYPES = ["windows", "android", "linux", "macos"] as const;
export type PlatformType = (typeof PLATFORM_TYPES)[number];

export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  email: text("email").notNull().unique("users_email_unique"),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const userSettings = pgTable(
  "user_settings",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    timezone: text("timezone").notNull().default("UTC"),
    weekStartDay: smallint("week_start_day").notNull().default(1),
    captureWindowTitles: boolean("capture_window_titles").notNull().default(false),
    afkThresholdSec: integer("afk_threshold_sec").notNull().default(300),
    focusMinBlockSec: integer("focus_min_block_sec").notNull().default(1500),
    focusGraceSec: integer("focus_grace_sec").notNull().default(60),
    configVersion: integer("config_version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "user_settings_week_start_day_check",
      sql`${table.weekStartDay} >= 0 AND ${table.weekStartDay} <= 6`,
    ),
    check(
      "user_settings_afk_threshold_sec_check",
      sql`${table.afkThresholdSec} >= 60 AND ${table.afkThresholdSec} <= 3600`,
    ),
    check("user_settings_focus_min_block_sec_check", sql`${table.focusMinBlockSec} >= 300`),
    check(
      "user_settings_focus_grace_sec_check",
      sql`${table.focusGraceSec} >= 0 AND ${table.focusGraceSec} <= 600`,
    ),
    check("user_settings_config_version_check", sql`${table.configVersion} >= 1`),
  ],
);

export const devices = pgTable(
  "devices",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    platform: text("platform").notNull(),
    apiTokenHash: text("api_token_hash").notNull().unique("devices_api_token_hash_unique"),
    afkThresholdSec: integer("afk_threshold_sec"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "devices_platform_check",
      sql`${table.platform} IN ('windows', 'android', 'linux', 'macos')`,
    ),
    check(
      "devices_afk_threshold_sec_check",
      sql`${table.afkThresholdSec} IS NULL OR (${table.afkThresholdSec} >= 60 AND ${table.afkThresholdSec} <= 3600)`,
    ),
    index("devices_user_id_idx").on(table.userId),
  ],
);

export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    familyId: uuid("family_id").notNull(),
    tokenHash: text("token_hash").notNull().unique("refresh_tokens_token_hash_unique"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    replacedById: uuid("replaced_by_id").references((): AnyPgColumn => refreshTokens.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("refresh_tokens_user_id_idx").on(table.userId),
    index("refresh_tokens_family_id_idx").on(table.familyId),
    index("refresh_tokens_expires_at_idx").on(table.expiresAt),
  ],
);
