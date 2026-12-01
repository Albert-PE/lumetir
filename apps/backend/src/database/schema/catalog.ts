import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./users";

export const SOURCE_TYPES = ["desktop_app", "web_domain", "android_app"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const appGroups = pgTable(
  "app_groups",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    color: text("color").notNull(),
    isFocusable: boolean("is_focusable").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("app_groups_color_check", sql`${table.color} ~ '^#[0-9A-Fa-f]{6}$'`),
    unique("app_groups_user_slug_unique").on(table.userId, table.slug).nullsNotDistinct(),
  ],
);

export const canonicalApps = pgTable(
  "canonical_apps",
  {
    id: uuid("id").primaryKey(),
    slug: text("slug").notNull().unique("canonical_apps_slug_unique"),
    name: text("name").notNull(),
    defaultGroupId: uuid("default_group_id")
      .notNull()
      .references(() => appGroups.id, { onDelete: "restrict" }),
    iconSlug: text("icon_slug").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("canonical_apps_default_group_id_idx").on(table.defaultGroupId)],
);

export const appAliases = pgTable(
  "app_aliases",
  {
    id: uuid("id").primaryKey(),
    canonicalAppId: uuid("canonical_app_id")
      .notNull()
      .references(() => canonicalApps.id, { onDelete: "cascade" }),
    sourceType: text("source_type").notNull(),
    rawIdentifier: text("raw_identifier").notNull(),
  },
  (table) => [
    check(
      "app_aliases_source_type_check",
      sql`${table.sourceType} IN ('desktop_app', 'web_domain', 'android_app')`,
    ),
    unique("app_aliases_source_raw_unique").on(table.sourceType, table.rawIdentifier),
    index("app_aliases_canonical_app_id_idx").on(table.canonicalAppId),
  ],
);
