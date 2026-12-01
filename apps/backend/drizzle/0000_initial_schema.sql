CREATE TABLE "devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"platform" text NOT NULL,
	"api_token_hash" text NOT NULL,
	"afk_threshold_sec" integer,
	"revoked_at" timestamp with time zone,
	"last_sync_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "devices_api_token_hash_unique" UNIQUE("api_token_hash"),
	CONSTRAINT "devices_platform_check" CHECK ("devices"."platform" IN ('windows', 'android', 'linux', 'macos')),
	CONSTRAINT "devices_afk_threshold_sec_check" CHECK ("devices"."afk_threshold_sec" IS NULL OR ("devices"."afk_threshold_sec" >= 60 AND "devices"."afk_threshold_sec" <= 3600))
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"week_start_day" smallint DEFAULT 1 NOT NULL,
	"capture_window_titles" boolean DEFAULT false NOT NULL,
	"afk_threshold_sec" integer DEFAULT 300 NOT NULL,
	"focus_min_block_sec" integer DEFAULT 1500 NOT NULL,
	"focus_grace_sec" integer DEFAULT 60 NOT NULL,
	"config_version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_settings_week_start_day_check" CHECK ("user_settings"."week_start_day" >= 0 AND "user_settings"."week_start_day" <= 6),
	CONSTRAINT "user_settings_afk_threshold_sec_check" CHECK ("user_settings"."afk_threshold_sec" >= 60 AND "user_settings"."afk_threshold_sec" <= 3600),
	CONSTRAINT "user_settings_focus_min_block_sec_check" CHECK ("user_settings"."focus_min_block_sec" >= 300),
	CONSTRAINT "user_settings_focus_grace_sec_check" CHECK ("user_settings"."focus_grace_sec" >= 0 AND "user_settings"."focus_grace_sec" <= 600),
	CONSTRAINT "user_settings_config_version_check" CHECK ("user_settings"."config_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "app_aliases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"canonical_app_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"raw_identifier" text NOT NULL,
	CONSTRAINT "app_aliases_source_raw_unique" UNIQUE("source_type","raw_identifier"),
	CONSTRAINT "app_aliases_source_type_check" CHECK ("app_aliases"."source_type" IN ('desktop_app', 'web_domain', 'android_app'))
);
--> statement-breakpoint
CREATE TABLE "app_groups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"color" text NOT NULL,
	"is_focusable" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_groups_user_slug_unique" UNIQUE NULLS NOT DISTINCT("user_id","slug"),
	CONSTRAINT "app_groups_color_check" CHECK ("app_groups"."color" ~ '^#[0-9A-Fa-f]{6}$')
);
--> statement-breakpoint
CREATE TABLE "canonical_apps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"default_group_id" uuid NOT NULL,
	"icon_slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canonical_apps_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "goals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid,
	"goal_series_id" uuid NOT NULL,
	"canonical_app_id" uuid,
	"app_group_id" uuid,
	"raw_source_type" text,
	"raw_identifier" text,
	"period_type" text NOT NULL,
	"target_sec" integer NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goals_raw_source_type_check" CHECK ("goals"."raw_source_type" IS NULL OR "goals"."raw_source_type" IN ('desktop_app', 'web_domain', 'android_app')),
	CONSTRAINT "goals_period_type_check" CHECK ("goals"."period_type" IN ('daily', 'weekly', 'monthly')),
	CONSTRAINT "goals_target_sec_check" CHECK ("goals"."target_sec" > 0),
	CONSTRAINT "goals_effective_dates_check" CHECK ("goals"."effective_to" IS NULL OR "goals"."effective_to" >= "goals"."effective_from"),
	CONSTRAINT "goals_arc_target_check" CHECK ((((CASE WHEN "goals"."canonical_app_id" IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN "goals"."app_group_id" IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN "goals"."raw_source_type" IS NOT NULL AND "goals"."raw_identifier" IS NOT NULL THEN 1 ELSE 0 END)) = 1 AND (("goals"."raw_source_type" IS NULL) = ("goals"."raw_identifier" IS NULL))))
);
--> statement-breakpoint
CREATE TABLE "usage_limits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid,
	"canonical_app_id" uuid,
	"app_group_id" uuid,
	"raw_source_type" text,
	"raw_identifier" text,
	"daily_limit_sec" integer NOT NULL,
	"reminder_interval_sec" integer,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_limits_target_unique" UNIQUE NULLS NOT DISTINCT("user_id","device_id","canonical_app_id","app_group_id","raw_source_type","raw_identifier"),
	CONSTRAINT "usage_limits_raw_source_type_check" CHECK ("usage_limits"."raw_source_type" IS NULL OR "usage_limits"."raw_source_type" IN ('desktop_app', 'web_domain', 'android_app')),
	CONSTRAINT "usage_limits_daily_limit_sec_check" CHECK ("usage_limits"."daily_limit_sec" > 0),
	CONSTRAINT "usage_limits_reminder_interval_sec_check" CHECK ("usage_limits"."reminder_interval_sec" IS NULL OR "usage_limits"."reminder_interval_sec" > 0),
	CONSTRAINT "usage_limits_arc_target_check" CHECK ((((CASE WHEN "usage_limits"."canonical_app_id" IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN "usage_limits"."app_group_id" IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN "usage_limits"."raw_source_type" IS NOT NULL AND "usage_limits"."raw_identifier" IS NOT NULL THEN 1 ELSE 0 END)) = 1 AND (("usage_limits"."raw_source_type" IS NULL) = ("usage_limits"."raw_identifier" IS NULL))))
);
--> statement-breakpoint
CREATE TABLE "user_app_group_overrides" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid,
	"canonical_app_id" uuid,
	"raw_source_type" text,
	"raw_identifier" text,
	"app_group_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_app_group_overrides_unique" UNIQUE NULLS NOT DISTINCT("user_id","device_id","canonical_app_id","raw_source_type","raw_identifier"),
	CONSTRAINT "user_app_group_overrides_raw_source_type_check" CHECK ("user_app_group_overrides"."raw_source_type" IS NULL OR "user_app_group_overrides"."raw_source_type" IN ('desktop_app', 'web_domain', 'android_app')),
	CONSTRAINT "user_app_group_overrides_arc_target_check" CHECK ((("user_app_group_overrides"."canonical_app_id" IS NOT NULL AND "user_app_group_overrides"."raw_source_type" IS NULL AND "user_app_group_overrides"."raw_identifier" IS NULL) OR ("user_app_group_overrides"."canonical_app_id" IS NULL AND "user_app_group_overrides"."raw_source_type" IS NOT NULL AND "user_app_group_overrides"."raw_identifier" IS NOT NULL)))
);
--> statement-breakpoint
CREATE TABLE "user_ignored_identifiers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid,
	"source_type" text NOT NULL,
	"raw_identifier" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_ignored_identifiers_unique" UNIQUE NULLS NOT DISTINCT("user_id","device_id","source_type","raw_identifier"),
	CONSTRAINT "user_ignored_identifiers_source_type_check" CHECK ("user_ignored_identifiers"."source_type" IN ('desktop_app', 'web_domain', 'android_app'))
);
--> statement-breakpoint
CREATE TABLE "activity_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"client_session_id" uuid NOT NULL,
	"canonical_app_id" uuid,
	"source_type" text NOT NULL,
	"raw_identifier" text NOT NULL,
	"window_title" text,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"duration_sec" integer GENERATED ALWAYS AS (EXTRACT(EPOCH FROM ("ended_at" - "started_at"))::integer) STORED NOT NULL,
	CONSTRAINT "activity_sessions_device_client_session_unique" UNIQUE("device_id","client_session_id"),
	CONSTRAINT "activity_sessions_source_type_check" CHECK ("activity_sessions"."source_type" IN ('desktop_app', 'web_domain', 'android_app')),
	CONSTRAINT "activity_sessions_time_range_check" CHECK ("activity_sessions"."ended_at" > "activity_sessions"."started_at")
);
--> statement-breakpoint
CREATE TABLE "limit_alert_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"limit_id" uuid NOT NULL,
	"client_event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"triggered_at" timestamp with time zone NOT NULL,
	"accumulated_sec" integer NOT NULL,
	CONSTRAINT "limit_alert_events_device_client_event_unique" UNIQUE("device_id","client_event_id"),
	CONSTRAINT "limit_alert_events_event_type_check" CHECK ("limit_alert_events"."event_type" IN ('threshold_reached', 'reminder_fired')),
	CONSTRAINT "limit_alert_events_accumulated_sec_check" CHECK ("limit_alert_events"."accumulated_sec" >= 0)
);
--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_aliases" ADD CONSTRAINT "app_aliases_canonical_app_id_canonical_apps_id_fk" FOREIGN KEY ("canonical_app_id") REFERENCES "public"."canonical_apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_groups" ADD CONSTRAINT "app_groups_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canonical_apps" ADD CONSTRAINT "canonical_apps_default_group_id_app_groups_id_fk" FOREIGN KEY ("default_group_id") REFERENCES "public"."app_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_canonical_app_id_canonical_apps_id_fk" FOREIGN KEY ("canonical_app_id") REFERENCES "public"."canonical_apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_app_group_id_app_groups_id_fk" FOREIGN KEY ("app_group_id") REFERENCES "public"."app_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_limits" ADD CONSTRAINT "usage_limits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_limits" ADD CONSTRAINT "usage_limits_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_limits" ADD CONSTRAINT "usage_limits_canonical_app_id_canonical_apps_id_fk" FOREIGN KEY ("canonical_app_id") REFERENCES "public"."canonical_apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_limits" ADD CONSTRAINT "usage_limits_app_group_id_app_groups_id_fk" FOREIGN KEY ("app_group_id") REFERENCES "public"."app_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_app_group_overrides" ADD CONSTRAINT "user_app_group_overrides_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_app_group_overrides" ADD CONSTRAINT "user_app_group_overrides_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_app_group_overrides" ADD CONSTRAINT "user_app_group_overrides_canonical_app_id_canonical_apps_id_fk" FOREIGN KEY ("canonical_app_id") REFERENCES "public"."canonical_apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_app_group_overrides" ADD CONSTRAINT "user_app_group_overrides_app_group_id_app_groups_id_fk" FOREIGN KEY ("app_group_id") REFERENCES "public"."app_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_ignored_identifiers" ADD CONSTRAINT "user_ignored_identifiers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_ignored_identifiers" ADD CONSTRAINT "user_ignored_identifiers_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_sessions" ADD CONSTRAINT "activity_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_sessions" ADD CONSTRAINT "activity_sessions_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_sessions" ADD CONSTRAINT "activity_sessions_canonical_app_id_canonical_apps_id_fk" FOREIGN KEY ("canonical_app_id") REFERENCES "public"."canonical_apps"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "limit_alert_events" ADD CONSTRAINT "limit_alert_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "limit_alert_events" ADD CONSTRAINT "limit_alert_events_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "limit_alert_events" ADD CONSTRAINT "limit_alert_events_limit_id_usage_limits_id_fk" FOREIGN KEY ("limit_id") REFERENCES "public"."usage_limits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "devices_user_id_idx" ON "devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "app_aliases_canonical_app_id_idx" ON "app_aliases" USING btree ("canonical_app_id");--> statement-breakpoint
CREATE INDEX "canonical_apps_default_group_id_idx" ON "canonical_apps" USING btree ("default_group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "goals_active_target_unique" ON "goals" USING btree ("user_id","device_id","canonical_app_id","app_group_id","raw_source_type","raw_identifier","period_type") NULLS NOT DISTINCT WHERE "goals"."effective_to" IS NULL;--> statement-breakpoint
CREATE INDEX "goals_user_effective_idx" ON "goals" USING btree ("user_id","effective_from","effective_to");--> statement-breakpoint
CREATE INDEX "goals_series_idx" ON "goals" USING btree ("goal_series_id");--> statement-breakpoint
CREATE INDEX "activity_sessions_user_started_at_idx" ON "activity_sessions" USING btree ("user_id","started_at");--> statement-breakpoint
CREATE INDEX "activity_sessions_user_app_started_at_idx" ON "activity_sessions" USING btree ("user_id","canonical_app_id","started_at");--> statement-breakpoint
CREATE INDEX "limit_alert_events_user_triggered_at_idx" ON "limit_alert_events" USING btree ("user_id","triggered_at");