import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNull, or, type SQL, sql } from "drizzle-orm";
import { DRIZZLE_DB, type DrizzleDb } from "../database/database.module";
import {
  appGroups,
  canonicalApps,
  devices,
  type PlatformType,
  type SourceType,
  userSettings,
} from "../database/schema";
import { UNCATEGORIZED_GROUP_COLOR, UNCATEGORIZED_GROUP_NAME } from "./analytics.constants";
import type {
  AnalyticsDailyPoint,
  AnalyticsDeviceBreakdown,
  AnalyticsGroupSummary,
  AnalyticsHourlyHeatmapPoint,
  AnalyticsHourlyPoint,
  AnalyticsItemSummary,
  AnalyticsTargetFilter,
} from "./analytics.schemas";
import type { RhythmSessionRecord } from "./analytics.types";

export interface UserAnalyticsSettings {
  timezone: string;
  captureWindowTitles: boolean;
  focusMinBlockSec: number;
  focusGraceSec: number;
}

export interface AnalyticsQueryScope {
  userId: string;
  from: string;
  to: string;
  timezone: string;
  deviceId?: string;
  targetFilter: AnalyticsTargetFilter;
}

export interface SummaryItemsPagination {
  limit: number;
  offset: number;
  search?: string;
}

export interface PeriodTotalsResult {
  totalActiveSec: number;
  rawTotalSec: number;
  overlapSec: number;
}

export interface ConsolidatedItemsResult {
  items: AnalyticsItemSummary[];
  totalItemsCount: number;
}

interface RawConsolidatedItemJson {
  canonical_app_id: string | null;
  label: string;
  icon_slug: string | null;
  source_type: SourceType | null;
  raw_identifier: string | null;
  sources: SourceType[];
  group_id: string | null;
  group_name: string;
  total_sec: number;
  by_device: Array<{
    device_id: string;
    device_name: string;
    platform: PlatformType;
    total_sec: number;
  }>;
}

@Injectable()
export class AnalyticsRepository {
  constructor(@Inject(DRIZZLE_DB) private readonly db: DrizzleDb) {}

  async getUserSettings(userId: string): Promise<UserAnalyticsSettings | null> {
    const [row] = await this.db
      .select({
        timezone: userSettings.timezone,
        captureWindowTitles: userSettings.captureWindowTitles,
        focusMinBlockSec: userSettings.focusMinBlockSec,
        focusGraceSec: userSettings.focusGraceSec,
      })
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);

    return row ?? null;
  }

  async userOwnsDevice(userId: string, deviceId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: devices.id })
      .from(devices)
      .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
      .limit(1);

    return row !== undefined;
  }

  async userCanAccessGroup(userId: string, groupId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: appGroups.id })
      .from(appGroups)
      .where(
        and(eq(appGroups.id, groupId), or(isNull(appGroups.userId), eq(appGroups.userId, userId))),
      )
      .limit(1);

    return row !== undefined;
  }

  async canonicalAppExists(canonicalAppId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: canonicalApps.id })
      .from(canonicalApps)
      .where(eq(canonicalApps.id, canonicalAppId))
      .limit(1);

    return row !== undefined;
  }

  async getPeriodTotals(scope: AnalyticsQueryScope): Promise<PeriodTotalsResult> {
    const filteredCte = this.buildFilteredSessionsCte(scope);
    const result = await this.db.execute<{
      total_active_sec: number | string;
      raw_total_sec: number | string;
    }>(sql`
      WITH ${filteredCte},
      global_merged AS (
        SELECT range_agg(clipped_range) AS merged_ranges
        FROM filtered_sessions
      ),
      global_total AS (
        SELECT
          COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
            0
          ) AS total_active_sec
        FROM global_merged gm
        LEFT JOIN LATERAL unnest(gm.merged_ranges) AS r ON true
      ),
      device_merged AS (
        SELECT
          device_id,
          range_agg(clipped_range) AS merged_ranges
        FROM filtered_sessions
        GROUP BY device_id
      ),
      device_totals AS (
        SELECT
          dm.device_id,
          COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
            0
          ) AS device_sec
        FROM device_merged dm
        LEFT JOIN LATERAL unnest(dm.merged_ranges) AS r ON true
        GROUP BY dm.device_id
      )
      SELECT
        gt.total_active_sec,
        COALESCE((SELECT SUM(dt.device_sec)::integer FROM device_totals dt), 0) AS raw_total_sec
      FROM global_total gt
    `);

    const row = result.rows[0];
    const totalActiveSec = Number(row?.total_active_sec ?? 0);
    const rawTotalSec = Number(row?.raw_total_sec ?? 0);
    const overlapSec = Math.max(0, rawTotalSec - totalActiveSec);

    return {
      totalActiveSec,
      rawTotalSec,
      overlapSec,
    };
  }

  async getPeriodActiveSec(scope: AnalyticsQueryScope): Promise<number> {
    const filteredCte = this.buildFilteredSessionsCte(scope);
    const result = await this.db.execute<{
      total_active_sec: number | string;
    }>(sql`
      WITH ${filteredCte},
      global_merged AS (
        SELECT range_agg(clipped_range) AS merged_ranges
        FROM filtered_sessions
      )
      SELECT
        COALESCE(
          ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
          0
        ) AS total_active_sec
      FROM global_merged gm
      LEFT JOIN LATERAL unnest(gm.merged_ranges) AS r ON true
    `);

    return Number(result.rows[0]?.total_active_sec ?? 0);
  }

  async getHourlyBreakdown(scope: AnalyticsQueryScope): Promise<AnalyticsHourlyPoint[]> {
    const filteredCte = this.buildFilteredSessionsCte(scope);
    const result = await this.db.execute<{
      hour: number | string;
      active_sec: number | string;
    }>(sql`
      WITH ${filteredCte},
      hour_slots AS (
        SELECT
          EXTRACT(HOUR FROM h AT TIME ZONE ${scope.timezone}::text)::integer AS local_hour,
          tstzrange(h, LEAST(h + INTERVAL '1 hour', b.range_end), '[)') AS hour_range
        FROM bounds b
        CROSS JOIN LATERAL generate_series(
          b.range_start,
          b.range_end - INTERVAL '1 second',
          INTERVAL '1 hour'
        ) AS h
      ),
      hour_merged AS (
        SELECT
          hs.local_hour,
          range_agg(fs.clipped_range * hs.hour_range) AS merged_ranges
        FROM hour_slots hs
        INNER JOIN filtered_sessions fs
          ON fs.clipped_range && hs.hour_range
        GROUP BY hs.local_hour
      ),
      hour_totals AS (
        SELECT
          hm.local_hour,
          COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
            0
          ) AS active_sec
        FROM hour_merged hm
        LEFT JOIN LATERAL unnest(hm.merged_ranges) AS r ON true
        GROUP BY hm.local_hour
      )
      SELECT
        all_hours.hour::integer AS hour,
        COALESCE(ht.active_sec, 0)::integer AS active_sec
      FROM generate_series(0, 23) AS all_hours(hour)
      LEFT JOIN hour_totals ht
        ON ht.local_hour = all_hours.hour
      ORDER BY all_hours.hour ASC
    `);

    return result.rows.map((row) => ({
      hour: Number(row.hour),
      active_sec: Number(row.active_sec),
    }));
  }

  async getDailyBreakdown(scope: AnalyticsQueryScope): Promise<AnalyticsDailyPoint[]> {
    const filteredCte = this.buildFilteredSessionsCte(scope);
    const result = await this.db.execute<{
      date: string;
      active_sec: number | string;
    }>(sql`
      WITH ${filteredCte},
      day_slots AS (
        SELECT
          d::date AS bucket_date,
          tstzrange(
            (d AT TIME ZONE ${scope.timezone}::text),
            (((d::date + 1)::timestamp) AT TIME ZONE ${scope.timezone}::text),
            '[)'
          ) AS day_range
        FROM generate_series(
          (${scope.from}::date)::timestamp,
          (${scope.to}::date)::timestamp,
          INTERVAL '1 day'
        ) AS d
      ),
      day_merged AS (
        SELECT
          ds.bucket_date,
          range_agg(fs.clipped_range * ds.day_range) AS merged_ranges
        FROM day_slots ds
        INNER JOIN filtered_sessions fs
          ON fs.clipped_range && ds.day_range
        GROUP BY ds.bucket_date
      ),
      day_totals AS (
        SELECT
          dm.bucket_date,
          COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
            0
          ) AS active_sec
        FROM day_merged dm
        LEFT JOIN LATERAL unnest(dm.merged_ranges) AS r ON true
        GROUP BY dm.bucket_date
      )
      SELECT
        to_char(ds.bucket_date, 'YYYY-MM-DD') AS date,
        COALESCE(dt.active_sec, 0)::integer AS active_sec
      FROM day_slots ds
      LEFT JOIN day_totals dt
        ON dt.bucket_date = ds.bucket_date
      ORDER BY ds.bucket_date ASC
    `);

    return result.rows.map((row) => ({
      date: row.date,
      active_sec: Number(row.active_sec),
    }));
  }

  async getGroupBreakdown(scope: AnalyticsQueryScope): Promise<AnalyticsGroupSummary[]> {
    const filteredCte = this.buildFilteredSessionsCte(scope);
    const result = await this.db.execute<{
      group_id: string | null;
      name: string;
      color: string;
      is_focusable: boolean;
      total_sec: number | string;
      raw_total_sec: number | string;
    }>(sql`
      WITH ${filteredCte},
      group_merged AS (
        SELECT
          effective_group_id,
          range_agg(clipped_range) AS merged_ranges
        FROM filtered_sessions
        GROUP BY effective_group_id
      ),
      group_dedup AS (
        SELECT
          gm.effective_group_id,
          COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
            0
          ) AS total_sec
        FROM group_merged gm
        LEFT JOIN LATERAL unnest(gm.merged_ranges) AS r ON true
        GROUP BY gm.effective_group_id
      ),
      group_device_merged AS (
        SELECT
          effective_group_id,
          device_id,
          range_agg(clipped_range) AS merged_ranges
        FROM filtered_sessions
        GROUP BY effective_group_id, device_id
      ),
      group_device_totals AS (
        SELECT
          gdm.effective_group_id,
          gdm.device_id,
          COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
            0
          ) AS device_sec
        FROM group_device_merged gdm
        LEFT JOIN LATERAL unnest(gdm.merged_ranges) AS r ON true
        GROUP BY gdm.effective_group_id, gdm.device_id
      ),
      group_raw AS (
        SELECT
          effective_group_id,
          COALESCE(SUM(device_sec)::integer, 0) AS raw_total_sec
        FROM group_device_totals
        GROUP BY effective_group_id
      )
      SELECT
        gd.effective_group_id AS group_id,
        COALESCE(ag.name, ${UNCATEGORIZED_GROUP_NAME}) AS name,
        COALESCE(ag.color, ${UNCATEGORIZED_GROUP_COLOR}) AS color,
        COALESCE(ag.is_focusable, false) AS is_focusable,
        gd.total_sec,
        COALESCE(gr.raw_total_sec, 0) AS raw_total_sec
      FROM group_dedup gd
      LEFT JOIN group_raw gr
        ON gr.effective_group_id IS NOT DISTINCT FROM gd.effective_group_id
      LEFT JOIN app_groups ag
        ON ag.id = gd.effective_group_id
      ORDER BY gd.total_sec DESC, COALESCE(ag.name, ${UNCATEGORIZED_GROUP_NAME}) ASC
    `);

    return result.rows.map((row) => {
      const totalSec = Number(row.total_sec);
      const rawTotalSec = Number(row.raw_total_sec);
      return {
        group_id: row.group_id,
        name: row.name,
        color: row.color,
        is_focusable: Boolean(row.is_focusable),
        total_sec: totalSec,
        raw_total_sec: rawTotalSec,
        overlap_sec: Math.max(0, rawTotalSec - totalSec),
      };
    });
  }

  async getConsolidatedItems(
    scope: AnalyticsQueryScope,
    pagination: SummaryItemsPagination,
  ): Promise<ConsolidatedItemsResult> {
    const filteredCte = this.buildFilteredSessionsCte(scope);
    const searchFilterSql = pagination.search
      ? sql`(STRPOS(LOWER(it.label), LOWER(${pagination.search})) > 0 OR (it.raw_identifier IS NOT NULL AND STRPOS(LOWER(it.raw_identifier), LOWER(${pagination.search})) > 0))`
      : sql`TRUE`;

    const result = await this.db.execute<{
      total_items_count: number | string;
      items: RawConsolidatedItemJson[] | null;
    }>(sql`
      WITH ${filteredCte},
      keyed_sessions AS (
        SELECT
          fs.*,
          CASE
            WHEN fs.canonical_app_id IS NOT NULL THEN 'c:' || fs.canonical_app_id::text
            ELSE 'r:' || fs.source_type || ':' || fs.normalized_raw_identifier
          END AS item_key
        FROM filtered_sessions fs
      ),
      raw_label_rankings AS (
        SELECT
          ks.item_key,
          ks.raw_identifier,
          ROW_NUMBER() OVER (
            PARTITION BY ks.item_key
            ORDER BY
              SUM(EXTRACT(EPOCH FROM (upper(ks.clipped_range) - lower(ks.clipped_range)))) DESC,
              ks.raw_identifier COLLATE "C" ASC
          ) AS rn
        FROM keyed_sessions ks
        WHERE ks.canonical_app_id IS NULL
        GROUP BY ks.item_key, ks.raw_identifier
      ),
      representative_raw_labels AS (
        SELECT item_key, raw_identifier
        FROM raw_label_rankings
        WHERE rn = 1
      ),
      item_merged AS (
        SELECT
          ks.item_key,
          ks.canonical_app_id,
          MAX(ks.canonical_app_name) AS canonical_app_name,
          MAX(ks.canonical_icon_slug) AS canonical_icon_slug,
          MAX(ks.canonical_default_group_id::text)::uuid AS canonical_default_group_id,
          CASE
            WHEN ks.canonical_app_id IS NULL THEN MIN(ks.source_type)
            ELSE NULL
          END AS unmapped_source_type,
          CASE
            WHEN ks.canonical_app_id IS NULL THEN MIN(ks.normalized_raw_identifier)
            ELSE NULL
          END AS unmapped_raw_identifier,
          ARRAY_AGG(DISTINCT ks.source_type ORDER BY ks.source_type ASC) AS sources,
          range_agg(ks.clipped_range) AS merged_ranges
        FROM keyed_sessions ks
        GROUP BY ks.item_key, ks.canonical_app_id
      ),
      item_totals AS (
        SELECT
          im.item_key,
          im.canonical_app_id,
          CASE
            WHEN im.canonical_app_id IS NOT NULL THEN im.canonical_app_name
            ELSE COALESCE(rl.raw_identifier, im.unmapped_raw_identifier)
          END AS label,
          im.canonical_icon_slug AS icon_slug,
          im.canonical_default_group_id,
          im.unmapped_source_type AS source_type,
          im.unmapped_raw_identifier AS raw_identifier,
          im.sources,
          COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
            0
          ) AS total_sec
        FROM item_merged im
        LEFT JOIN representative_raw_labels rl
          ON rl.item_key = im.item_key
        LEFT JOIN LATERAL unnest(im.merged_ranges) AS r ON true
        GROUP BY
          im.item_key,
          im.canonical_app_id,
          im.canonical_app_name,
          im.canonical_icon_slug,
          im.canonical_default_group_id,
          im.unmapped_source_type,
          im.unmapped_raw_identifier,
          im.sources,
          rl.raw_identifier
      ),
      searched_items AS (
        SELECT it.*
        FROM item_totals it
        WHERE ${searchFilterSql}
      ),
      total_count AS (
        SELECT COUNT(*)::integer AS total_items_count
        FROM searched_items
      ),
      paged_items AS (
        SELECT *
        FROM searched_items
        ORDER BY total_sec DESC, label ASC, item_key ASC
        LIMIT ${pagination.limit}
        OFFSET ${pagination.offset}
      ),
      item_group_merged AS (
        SELECT
          ks.item_key,
          ks.effective_group_id,
          range_agg(ks.clipped_range) AS merged_ranges
        FROM keyed_sessions ks
        INNER JOIN paged_items pi
          ON pi.item_key = ks.item_key
        GROUP BY ks.item_key, ks.effective_group_id
      ),
      item_group_totals AS (
        SELECT
          igm.item_key,
          igm.effective_group_id,
          COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
            0
          ) AS group_sec
        FROM item_group_merged igm
        LEFT JOIN LATERAL unnest(igm.merged_ranges) AS r ON true
        GROUP BY igm.item_key, igm.effective_group_id
      ),
      dominant_group_ranked AS (
        SELECT
          igt.item_key,
          igt.effective_group_id AS group_id,
          COALESCE(ag.name, ${UNCATEGORIZED_GROUP_NAME}) AS group_name,
          ROW_NUMBER() OVER (
            PARTITION BY igt.item_key
            ORDER BY
              igt.group_sec DESC,
              CASE
                WHEN pi.canonical_default_group_id IS NOT NULL
                 AND igt.effective_group_id = pi.canonical_default_group_id THEN 0
                ELSE 1
              END ASC,
              CASE WHEN igt.effective_group_id IS NULL THEN 1 ELSE 0 END ASC,
              COALESCE(ag.name, ${UNCATEGORIZED_GROUP_NAME}) ASC
          ) AS rn
        FROM item_group_totals igt
        INNER JOIN paged_items pi
          ON pi.item_key = igt.item_key
        LEFT JOIN app_groups ag
          ON ag.id = igt.effective_group_id
      ),
      item_dominant_group AS (
        SELECT item_key, group_id, group_name
        FROM dominant_group_ranked
        WHERE rn = 1
      ),
      item_device_merged AS (
        SELECT
          ks.item_key,
          ks.device_id,
          MAX(ks.device_name) AS device_name,
          MAX(ks.device_platform) AS device_platform,
          range_agg(ks.clipped_range) AS merged_ranges
        FROM keyed_sessions ks
        INNER JOIN paged_items pi
          ON pi.item_key = ks.item_key
        GROUP BY ks.item_key, ks.device_id
      ),
      item_device_totals AS (
        SELECT
          idm.item_key,
          idm.device_id,
          idm.device_name,
          idm.device_platform,
          COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
            0
          ) AS total_sec
        FROM item_device_merged idm
        LEFT JOIN LATERAL unnest(idm.merged_ranges) AS r ON true
        GROUP BY idm.item_key, idm.device_id, idm.device_name, idm.device_platform
      )
      SELECT
        tc.total_items_count,
        COALESCE(
          (
            SELECT json_agg(
              json_build_object(
                'canonical_app_id', pi.canonical_app_id,
                'label', pi.label,
                'icon_slug', pi.icon_slug,
                'source_type', pi.source_type,
                'raw_identifier', pi.raw_identifier,
                'sources', pi.sources,
                'group_id', COALESCE(dg.group_id, pi.canonical_default_group_id),
                'group_name', COALESCE(dg.group_name, def_ag.name, ${UNCATEGORIZED_GROUP_NAME}),
                'total_sec', pi.total_sec,
                'by_device', COALESCE(
                  (
                    SELECT json_agg(
                      json_build_object(
                        'device_id', idt.device_id,
                        'device_name', idt.device_name,
                        'platform', idt.device_platform,
                        'total_sec', idt.total_sec
                      )
                      ORDER BY idt.total_sec DESC, idt.device_name ASC, idt.device_id ASC
                    )
                    FROM item_device_totals idt
                    WHERE idt.item_key = pi.item_key
                  ),
                  '[]'::json
                )
              )
              ORDER BY pi.total_sec DESC, pi.label ASC, pi.item_key ASC
            )
            FROM paged_items pi
            LEFT JOIN item_dominant_group dg
              ON dg.item_key = pi.item_key
            LEFT JOIN app_groups def_ag
              ON def_ag.id = pi.canonical_default_group_id
          ),
          '[]'::json
        ) AS items
      FROM total_count tc
    `);

    const row = result.rows[0];
    const totalItemsCount = Number(row?.total_items_count ?? 0);
    const rawItems = Array.isArray(row?.items) ? row.items : [];

    const items: AnalyticsItemSummary[] = rawItems.map((item) => {
      const byDevice: AnalyticsDeviceBreakdown[] = Array.isArray(item.by_device)
        ? item.by_device.map((device) => ({
            device_id: device.device_id,
            device_name: device.device_name,
            platform: device.platform,
            total_sec: Number(device.total_sec),
          }))
        : [];
      const totalSec = Number(item.total_sec);
      const rawTotalSec = byDevice.reduce((sum, device) => sum + device.total_sec, 0);
      const overlapSec = Math.max(0, rawTotalSec - totalSec);

      return {
        canonical_app_id: item.canonical_app_id,
        label: item.label,
        icon_slug: item.icon_slug,
        source_type: item.source_type,
        raw_identifier: item.raw_identifier,
        sources: Array.isArray(item.sources) ? item.sources : [],
        group_id: item.group_id,
        group_name: item.group_name,
        total_sec: totalSec,
        raw_total_sec: rawTotalSec,
        overlap_sec: overlapSec,
        by_device: byDevice,
      };
    });

    return {
      items,
      totalItemsCount,
    };
  }

  /**
   * Fetches clipped sessions for the rhythm engine BEFORE applying target filters
   * (so interruptions from excluded apps/groups are preserved when computing focus blocks).
   * Respects device_id and non-destructive ignore-list rules, and masks window_title in SQL
   * whenever captureWindowTitles is false.
   */
  async getClippedSessionsForRhythm(params: {
    userId: string;
    from: string;
    to: string;
    timezone: string;
    deviceId?: string;
    captureWindowTitles: boolean;
  }): Promise<RhythmSessionRecord[]> {
    const baseCte = this.buildBaseSessionsCte({
      userId: params.userId,
      from: params.from,
      to: params.to,
      timezone: params.timezone,
      deviceId: params.deviceId,
      captureWindowTitles: params.captureWindowTitles,
    });

    const result = await this.db.execute<{
      device_id: string;
      device_name: string;
      device_platform: PlatformType;
      canonical_app_id: string | null;
      canonical_app_name: string | null;
      canonical_icon_slug: string | null;
      source_type: SourceType;
      raw_identifier: string;
      window_title: string | null;
      effective_group_id: string | null;
      group_name: string;
      group_color: string;
      is_focusable: boolean;
      started_at: Date | string;
      ended_at: Date | string;
    }>(sql`
      WITH ${baseCte}
      SELECT
        bs.device_id,
        bs.device_name,
        bs.device_platform,
        bs.canonical_app_id,
        bs.canonical_app_name,
        bs.canonical_icon_slug,
        bs.source_type,
        bs.raw_identifier,
        bs.window_title,
        bs.effective_group_id,
        COALESCE(ag.name, ${UNCATEGORIZED_GROUP_NAME}) AS group_name,
        COALESCE(ag.color, ${UNCATEGORIZED_GROUP_COLOR}) AS group_color,
        COALESCE(ag.is_focusable, false) AS is_focusable,
        lower(bs.clipped_range) AS started_at,
        upper(bs.clipped_range) AS ended_at
      FROM base_sessions bs
      LEFT JOIN app_groups ag
        ON ag.id = bs.effective_group_id
      WHERE NOT isempty(bs.clipped_range)
      ORDER BY lower(bs.clipped_range) ASC, upper(bs.clipped_range) ASC, bs.device_id ASC
    `);

    return result.rows.map((row) => ({
      deviceId: row.device_id,
      deviceName: row.device_name,
      platform: row.device_platform,
      canonicalAppId: row.canonical_app_id,
      canonicalAppName: row.canonical_app_name,
      iconSlug: row.canonical_icon_slug,
      sourceType: row.source_type,
      rawIdentifier: row.raw_identifier,
      windowTitle: params.captureWindowTitles ? row.window_title : null,
      groupId: row.effective_group_id,
      groupName: row.group_name,
      groupColor: row.group_color,
      isFocusable: Boolean(row.is_focusable),
      startedAtMs: this.toEpochMs(row.started_at),
      endedAtMs: this.toEpochMs(row.ended_at),
    }));
  }

  async getHourlyHeatmap(scope: AnalyticsQueryScope): Promise<AnalyticsHourlyHeatmapPoint[]> {
    const filteredCte = this.buildFilteredSessionsCte(scope);
    const result = await this.db.execute<{
      date: string;
      hour: number | string;
      active_sec: number | string;
    }>(sql`
      WITH ${filteredCte},
      hour_slots AS (
        SELECT
          to_char(h AT TIME ZONE ${scope.timezone}::text, 'YYYY-MM-DD') AS local_date,
          EXTRACT(HOUR FROM h AT TIME ZONE ${scope.timezone}::text)::integer AS local_hour,
          tstzrange(h, LEAST(h + INTERVAL '1 hour', b.range_end), '[)') AS hour_range
        FROM bounds b
        CROSS JOIN LATERAL generate_series(
          b.range_start,
          b.range_end - INTERVAL '1 second',
          INTERVAL '1 hour'
        ) AS h
      ),
      heatmap_merged AS (
        SELECT
          hs.local_date,
          hs.local_hour,
          range_agg(fs.clipped_range * hs.hour_range) AS merged_ranges
        FROM hour_slots hs
        INNER JOIN filtered_sessions fs
          ON fs.clipped_range && hs.hour_range
        GROUP BY hs.local_date, hs.local_hour
      ),
      heatmap_totals AS (
        SELECT
          hm.local_date AS date,
          hm.local_hour AS hour,
          COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r)))))::integer,
            0
          ) AS active_sec
        FROM heatmap_merged hm
        LEFT JOIN LATERAL unnest(hm.merged_ranges) AS r ON true
        GROUP BY hm.local_date, hm.local_hour
      )
      SELECT date, hour, active_sec
      FROM heatmap_totals
      WHERE active_sec > 0
      ORDER BY date ASC, hour ASC
    `);

    return result.rows.map((row) => ({
      date: row.date,
      hour: Number(row.hour),
      active_sec: Number(row.active_sec),
    }));
  }

  private buildBaseSessionsCte(params: {
    userId: string;
    from: string;
    to: string;
    timezone: string;
    deviceId?: string;
    captureWindowTitles: boolean;
  }): SQL {
    const deviceFilterSql = params.deviceId
      ? sql`AND s.device_id = ${params.deviceId}::uuid`
      : sql``;
    const windowTitleSelectSql = params.captureWindowTitles ? sql`s.window_title` : sql`NULL::text`;

    return sql`
      bounds AS (
        SELECT
          ((${params.from}::date)::timestamp AT TIME ZONE ${params.timezone}::text) AS range_start,
          (((${params.to}::date + 1)::timestamp) AT TIME ZONE ${params.timezone}::text) AS range_end
      ),
      dedup_overrides AS (
        SELECT
          device_id,
          canonical_app_id,
          raw_source_type,
          lower_raw_identifier,
          app_group_id
        FROM (
          SELECT
            ov.device_id,
            ov.canonical_app_id,
            ov.raw_source_type,
            LOWER(ov.raw_identifier) AS lower_raw_identifier,
            ov.app_group_id,
            ROW_NUMBER() OVER (
              PARTITION BY ov.device_id, ov.canonical_app_id, ov.raw_source_type, LOWER(ov.raw_identifier)
              ORDER BY ov.created_at DESC, ov.id DESC
            ) AS rn
          FROM user_app_group_overrides ov
          WHERE ov.user_id = ${params.userId}::uuid
        ) ranked
        WHERE ranked.rn = 1
      ),
      base_sessions AS (
        SELECT
          s.id,
          s.device_id,
          d.name AS device_name,
          d.platform AS device_platform,
          s.canonical_app_id,
          ca.name AS canonical_app_name,
          ca.icon_slug AS canonical_icon_slug,
          ca.default_group_id AS canonical_default_group_id,
          s.source_type,
          s.raw_identifier,
          LOWER(s.raw_identifier) AS normalized_raw_identifier,
          ${windowTitleSelectSql} AS window_title,
          COALESCE(
            ov_dev_raw.app_group_id,
            ov_glob_raw.app_group_id,
            ov_dev_canon.app_group_id,
            ov_glob_canon.app_group_id,
            ca.default_group_id
          ) AS effective_group_id,
          tstzrange(s.started_at, s.ended_at, '[)') * tstzrange(b.range_start, b.range_end, '[)') AS clipped_range
        FROM activity_sessions s
        CROSS JOIN bounds b
        INNER JOIN devices d
          ON d.id = s.device_id
        LEFT JOIN canonical_apps ca
          ON ca.id = s.canonical_app_id
        LEFT JOIN dedup_overrides ov_dev_raw
          ON ov_dev_raw.device_id = s.device_id
         AND ov_dev_raw.raw_source_type = s.source_type
         AND ov_dev_raw.lower_raw_identifier = LOWER(s.raw_identifier)
        LEFT JOIN dedup_overrides ov_glob_raw
          ON ov_glob_raw.device_id IS NULL
         AND ov_glob_raw.raw_source_type = s.source_type
         AND ov_glob_raw.lower_raw_identifier = LOWER(s.raw_identifier)
        LEFT JOIN dedup_overrides ov_dev_canon
          ON ov_dev_canon.device_id = s.device_id
         AND ov_dev_canon.canonical_app_id = s.canonical_app_id
        LEFT JOIN dedup_overrides ov_glob_canon
          ON ov_glob_canon.device_id IS NULL
         AND ov_glob_canon.canonical_app_id = s.canonical_app_id
        WHERE s.user_id = ${params.userId}::uuid
          AND s.started_at >= b.range_start - INTERVAL '24 hours'
          AND s.started_at < b.range_end
          AND s.ended_at > b.range_start
          ${deviceFilterSql}
          AND NOT EXISTS (
            SELECT 1
            FROM user_ignored_identifiers ig
            WHERE ig.user_id = s.user_id
              AND (ig.device_id IS NULL OR ig.device_id = s.device_id)
              AND ig.source_type = s.source_type
              AND LOWER(ig.raw_identifier) = LOWER(s.raw_identifier)
          )
      )
    `;
  }

  private buildFilteredSessionsCte(scope: AnalyticsQueryScope): SQL {
    const baseCte = this.buildBaseSessionsCte({
      userId: scope.userId,
      from: scope.from,
      to: scope.to,
      timezone: scope.timezone,
      deviceId: scope.deviceId,
      captureWindowTitles: false,
    });
    const targetFilterSql = this.buildTargetFilterSql(scope.targetFilter);

    return sql`
      ${baseCte},
      filtered_sessions AS (
        SELECT bs.*
        FROM base_sessions bs
        WHERE NOT isempty(bs.clipped_range)
          AND ${targetFilterSql}
      )
    `;
  }

  private buildTargetFilterSql(targetFilter: AnalyticsTargetFilter): SQL {
    switch (targetFilter.kind) {
      case "none":
        return sql`TRUE`;
      case "group":
        return sql`bs.effective_group_id = ${targetFilter.groupId}::uuid`;
      case "uncategorized":
        return sql`bs.effective_group_id IS NULL`;
      case "canonical_app":
        return sql`bs.canonical_app_id = ${targetFilter.canonicalAppId}::uuid`;
      case "raw_identifier":
        return sql`(bs.source_type = ${targetFilter.sourceType} AND bs.normalized_raw_identifier = ${targetFilter.rawIdentifier})`;
    }
  }

  private toEpochMs(value: Date | string): number {
    return value instanceof Date ? value.getTime() : Date.parse(value);
  }
}
