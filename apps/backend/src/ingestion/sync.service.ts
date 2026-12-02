import { BadRequestException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { generateUuidV7 } from "../common/uuid";
import { DRIZZLE_DB, type DrizzleDb } from "../database/database.module";
import {
  activitySessions,
  appAliases,
  appGroups,
  canonicalApps,
  devices,
  limitAlertEvents,
  type SourceType,
  usageLimits,
  userAppGroupOverrides,
  userIgnoredIdentifiers,
  userSettings,
} from "../database/schema";
import type { AuthenticatedDevice } from "../devices/device-token.guard";
import type {
  ActiveLimitSnapshot,
  DeviceConfigSnapshot,
  IdentifierMatcher,
  OtherDeviceUsageItem,
  SyncLimitAlertItem,
  SyncRequest,
  SyncResponse,
  SyncSessionItem,
} from "./sync.schemas";

interface UserSettingsRow {
  timezone: string;
  captureWindowTitles: boolean;
  afkThresholdSec: number;
  configVersion: number;
}

@Injectable()
export class SyncService {
  constructor(@Inject(DRIZZLE_DB) private readonly db: DrizzleDb) {}

  async sync(device: AuthenticatedDevice, input: SyncRequest): Promise<SyncResponse> {
    const now = new Date();

    const [settings] = await this.db
      .select({
        timezone: userSettings.timezone,
        captureWindowTitles: userSettings.captureWindowTitles,
        afkThresholdSec: userSettings.afkThresholdSec,
        configVersion: userSettings.configVersion,
      })
      .from(userSettings)
      .where(eq(userSettings.userId, device.userId))
      .limit(1);

    if (!settings) {
      throw new UnauthorizedException("User settings not found for authenticated device");
    }

    const deduplicatedSessions = this.deduplicateSessions(input.sessions);
    const deduplicatedAlerts = this.deduplicateAlerts(input.limit_alerts);

    await this.db.transaction(async (tx) => {
      if (deduplicatedAlerts.length > 0) {
        const requestedLimitIds = [...new Set(deduplicatedAlerts.map((alert) => alert.limit_id))];
        const ownedLimits = await tx
          .select({ id: usageLimits.id })
          .from(usageLimits)
          .where(
            and(
              eq(usageLimits.userId, device.userId),
              or(isNull(usageLimits.deviceId), eq(usageLimits.deviceId, device.deviceId)),
              inArray(usageLimits.id, requestedLimitIds),
            ),
          );

        if (ownedLimits.length !== requestedLimitIds.length) {
          throw new BadRequestException(
            "One or more limit_id values do not exist or do not apply to this device",
          );
        }
      }

      if (deduplicatedSessions.length > 0) {
        const uniqueLowerIdentifiers = [
          ...new Set(deduplicatedSessions.map((session) => session.raw_identifier.toLowerCase())),
        ];

        const aliasRows = await tx
          .select({
            canonicalAppId: appAliases.canonicalAppId,
            sourceType: appAliases.sourceType,
            rawIdentifier: appAliases.rawIdentifier,
          })
          .from(appAliases)
          .where(inArray(appAliases.rawIdentifier, uniqueLowerIdentifiers));

        const aliasMap = new Map<string, string>();
        for (const alias of aliasRows) {
          aliasMap.set(
            `${alias.sourceType}::${alias.rawIdentifier.toLowerCase()}`,
            alias.canonicalAppId,
          );
        }

        const sessionRows = deduplicatedSessions.map((session) => {
          const aliasKey = `${session.source_type}::${session.raw_identifier.toLowerCase()}`;
          const canonicalAppId = aliasMap.get(aliasKey) ?? null;
          const sanitizedWindowTitle = settings.captureWindowTitles
            ? (session.window_title ?? null)
            : null;

          return {
            id: generateUuidV7(),
            userId: device.userId,
            deviceId: device.deviceId,
            clientSessionId: session.client_session_id,
            canonicalAppId,
            sourceType: session.source_type,
            rawIdentifier: session.raw_identifier,
            windowTitle: sanitizedWindowTitle,
            startedAt: new Date(session.started_at),
            endedAt: new Date(session.ended_at),
          };
        });

        await tx
          .insert(activitySessions)
          .values(sessionRows)
          .onConflictDoUpdate({
            target: [activitySessions.deviceId, activitySessions.clientSessionId],
            set: {
              endedAt: sql`GREATEST(${activitySessions.endedAt}, excluded.ended_at)`,
              canonicalAppId: sql`excluded.canonical_app_id`,
              windowTitle: sql`excluded.window_title`,
            },
            setWhere: sql`excluded.ended_at > ${activitySessions.startedAt}`,
          });
      }

      if (deduplicatedAlerts.length > 0) {
        const alertRows = deduplicatedAlerts.map((alert) => ({
          id: generateUuidV7(),
          userId: device.userId,
          deviceId: device.deviceId,
          limitId: alert.limit_id,
          clientEventId: alert.client_event_id,
          eventType: alert.event_type,
          triggeredAt: new Date(alert.triggered_at),
          accumulatedSec: alert.accumulated_sec,
        }));

        await tx
          .insert(limitAlertEvents)
          .values(alertRows)
          .onConflictDoNothing({
            target: [limitAlertEvents.deviceId, limitAlertEvents.clientEventId],
          });
      }

      await tx.update(devices).set({ lastSyncAt: now }).where(eq(devices.id, device.deviceId));
    });

    const [otherDevicesTodayUsage, configSnapshot] = await Promise.all([
      this.computeOtherDevicesTodayUsage(device, settings.timezone),
      input.config_version !== settings.configVersion
        ? this.buildConfigSnapshot(device, settings)
        : Promise.resolve(null),
    ]);

    return {
      accepted_sessions: deduplicatedSessions.length,
      accepted_limit_alerts: deduplicatedAlerts.length,
      server_time: now.toISOString(),
      config_version: settings.configVersion,
      config_snapshot: configSnapshot,
      other_devices_today_usage: otherDevicesTodayUsage,
    };
  }

  private deduplicateSessions(sessions: SyncSessionItem[]): SyncSessionItem[] {
    if (sessions.length <= 1) {
      return sessions;
    }

    const byClientSessionId = new Map<string, SyncSessionItem>();
    for (const session of sessions) {
      byClientSessionId.set(session.client_session_id, session);
    }
    return [...byClientSessionId.values()];
  }

  private deduplicateAlerts(alerts: SyncLimitAlertItem[]): SyncLimitAlertItem[] {
    if (alerts.length <= 1) {
      return alerts;
    }

    const byClientEventId = new Map<string, SyncLimitAlertItem>();
    for (const alert of alerts) {
      if (!byClientEventId.has(alert.client_event_id)) {
        byClientEventId.set(alert.client_event_id, alert);
      }
    }
    return [...byClientEventId.values()];
  }

  private async computeOtherDevicesTodayUsage(
    device: AuthenticatedDevice,
    timezone: string,
  ): Promise<OtherDeviceUsageItem[]> {
    const result = await this.db.execute<{
      limit_id: string;
      accumulated_sec: number | string;
    }>(sql`
      WITH day_bounds AS (
        SELECT
          (date_trunc('day', NOW() AT TIME ZONE ${timezone}::text) AT TIME ZONE ${timezone}::text) AS day_start,
          ((date_trunc('day', NOW() AT TIME ZONE ${timezone}::text) + INTERVAL '1 day') AT TIME ZONE ${timezone}::text) AS day_end
      ),
      shared_limits AS (
        SELECT
          id,
          canonical_app_id,
          app_group_id,
          raw_source_type,
          raw_identifier
        FROM usage_limits
        WHERE user_id = ${device.userId}::uuid
          AND device_id IS NULL
          AND enabled = true
      ),
      other_sessions AS (
        SELECT
          s.source_type,
          s.raw_identifier,
          s.canonical_app_id,
          COALESCE(
            ov_dev_raw.app_group_id,
            ov_glob_raw.app_group_id,
            ov_dev_canon.app_group_id,
            ov_glob_canon.app_group_id,
            ca.default_group_id
          ) AS effective_group_id,
          tstzrange(s.started_at, s.ended_at, '[)') * tstzrange(b.day_start, b.day_end, '[)') AS clipped_range
        FROM activity_sessions s
        CROSS JOIN day_bounds b
        LEFT JOIN canonical_apps ca
          ON ca.id = s.canonical_app_id
        LEFT JOIN user_app_group_overrides ov_dev_raw
          ON ov_dev_raw.user_id = s.user_id
         AND ov_dev_raw.device_id = s.device_id
         AND ov_dev_raw.raw_source_type = s.source_type
         AND LOWER(ov_dev_raw.raw_identifier) = LOWER(s.raw_identifier)
        LEFT JOIN user_app_group_overrides ov_glob_raw
          ON ov_glob_raw.user_id = s.user_id
         AND ov_glob_raw.device_id IS NULL
         AND ov_glob_raw.raw_source_type = s.source_type
         AND LOWER(ov_glob_raw.raw_identifier) = LOWER(s.raw_identifier)
        LEFT JOIN user_app_group_overrides ov_dev_canon
          ON ov_dev_canon.user_id = s.user_id
         AND ov_dev_canon.device_id = s.device_id
         AND ov_dev_canon.canonical_app_id = s.canonical_app_id
        LEFT JOIN user_app_group_overrides ov_glob_canon
          ON ov_glob_canon.user_id = s.user_id
         AND ov_glob_canon.device_id IS NULL
         AND ov_glob_canon.canonical_app_id = s.canonical_app_id
        WHERE s.user_id = ${device.userId}::uuid
          AND s.device_id <> ${device.deviceId}::uuid
          AND s.started_at >= b.day_start - INTERVAL '2 hours'
          AND s.started_at < b.day_end
          AND s.ended_at > b.day_start
          AND NOT EXISTS (
            SELECT 1
            FROM user_ignored_identifiers ig
            WHERE ig.user_id = s.user_id
              AND (ig.device_id IS NULL OR ig.device_id = s.device_id)
              AND ig.source_type = s.source_type
              AND LOWER(ig.raw_identifier) = LOWER(s.raw_identifier)
          )
      ),
      matched_ranges AS (
        SELECT
          l.id AS limit_id,
          range_agg(os.clipped_range) AS merged_ranges
        FROM shared_limits l
        LEFT JOIN other_sessions os
          ON NOT isempty(os.clipped_range)
         AND (
           (l.canonical_app_id IS NOT NULL AND os.canonical_app_id = l.canonical_app_id)
           OR (l.app_group_id IS NOT NULL AND os.effective_group_id = l.app_group_id)
           OR (
             l.raw_source_type IS NOT NULL
             AND os.source_type = l.raw_source_type
             AND LOWER(os.raw_identifier) = LOWER(l.raw_identifier)
           )
         )
        GROUP BY l.id
      )
      SELECT
        mr.limit_id,
        COALESCE(
          ROUND(
            SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r))))
          )::integer,
          0
        ) AS accumulated_sec
      FROM matched_ranges mr
      LEFT JOIN LATERAL unnest(mr.merged_ranges) AS r ON true
      GROUP BY mr.limit_id
      ORDER BY mr.limit_id ASC
    `);

    return result.rows.map((row) => ({
      limit_id: row.limit_id,
      accumulated_sec: Number(row.accumulated_sec),
    }));
  }

  private async buildConfigSnapshot(
    device: AuthenticatedDevice,
    settings: UserSettingsRow,
  ): Promise<DeviceConfigSnapshot> {
    const [ignoredRows, activeLimitRows] = await Promise.all([
      this.db
        .select({
          sourceType: userIgnoredIdentifiers.sourceType,
          rawIdentifier: userIgnoredIdentifiers.rawIdentifier,
        })
        .from(userIgnoredIdentifiers)
        .where(
          and(
            eq(userIgnoredIdentifiers.userId, device.userId),
            or(
              isNull(userIgnoredIdentifiers.deviceId),
              eq(userIgnoredIdentifiers.deviceId, device.deviceId),
            ),
          ),
        ),
      this.db
        .select({
          id: usageLimits.id,
          canonicalAppId: usageLimits.canonicalAppId,
          appGroupId: usageLimits.appGroupId,
          rawSourceType: usageLimits.rawSourceType,
          rawIdentifier: usageLimits.rawIdentifier,
          dailyLimitSec: usageLimits.dailyLimitSec,
          reminderIntervalSec: usageLimits.reminderIntervalSec,
        })
        .from(usageLimits)
        .where(
          and(
            eq(usageLimits.userId, device.userId),
            eq(usageLimits.enabled, true),
            or(isNull(usageLimits.deviceId), eq(usageLimits.deviceId, device.deviceId)),
          ),
        ),
    ]);

    const ignoredIdentifiers = this.deduplicateAndSortIdentifiers(
      ignoredRows.map((row) => ({
        source_type: row.sourceType as SourceType,
        raw_identifier: row.rawIdentifier,
      })),
    );

    const activeLimits = await this.resolveActiveLimits(device, activeLimitRows);

    return {
      config_version: settings.configVersion,
      timezone: settings.timezone,
      capture_window_titles: settings.captureWindowTitles,
      effective_afk_threshold_sec: device.afkThresholdSec ?? settings.afkThresholdSec,
      ignored_identifiers: ignoredIdentifiers,
      active_limits: activeLimits,
    };
  }

  private async resolveActiveLimits(
    device: AuthenticatedDevice,
    limits: Array<{
      id: string;
      canonicalAppId: string | null;
      appGroupId: string | null;
      rawSourceType: string | null;
      rawIdentifier: string | null;
      dailyLimitSec: number;
      reminderIntervalSec: number | null;
    }>,
  ): Promise<ActiveLimitSnapshot[]> {
    if (limits.length === 0) {
      return [];
    }

    const canonicalLimitAppIds = [
      ...new Set(
        limits.map((limit) => limit.canonicalAppId).filter((id): id is string => id !== null),
      ),
    ];
    const groupLimitIds = [
      ...new Set(limits.map((limit) => limit.appGroupId).filter((id): id is string => id !== null)),
    ];

    const hasGroupLimits = groupLimitIds.length > 0;
    const hasCanonicalLimits = canonicalLimitAppIds.length > 0;

    const canonicalNameById = new Map<string, string>();
    const groupNameById = new Map<string, string>();
    const aliasesByCanonicalId = new Map<string, IdentifierMatcher[]>();
    const identifiersByGroupId = new Map<string, IdentifierMatcher[]>();

    if (hasGroupLimits) {
      const [groupRows, allCanonicalApps, allAliases, overrideRows] = await Promise.all([
        this.db
          .select({ id: appGroups.id, name: appGroups.name })
          .from(appGroups)
          .where(
            and(
              inArray(appGroups.id, groupLimitIds),
              or(isNull(appGroups.userId), eq(appGroups.userId, device.userId)),
            ),
          ),
        this.db
          .select({
            id: canonicalApps.id,
            name: canonicalApps.name,
            defaultGroupId: canonicalApps.defaultGroupId,
          })
          .from(canonicalApps),
        this.db
          .select({
            canonicalAppId: appAliases.canonicalAppId,
            sourceType: appAliases.sourceType,
            rawIdentifier: appAliases.rawIdentifier,
          })
          .from(appAliases),
        this.db
          .select({
            deviceId: userAppGroupOverrides.deviceId,
            canonicalAppId: userAppGroupOverrides.canonicalAppId,
            rawSourceType: userAppGroupOverrides.rawSourceType,
            rawIdentifier: userAppGroupOverrides.rawIdentifier,
            appGroupId: userAppGroupOverrides.appGroupId,
          })
          .from(userAppGroupOverrides)
          .where(
            and(
              eq(userAppGroupOverrides.userId, device.userId),
              or(
                isNull(userAppGroupOverrides.deviceId),
                eq(userAppGroupOverrides.deviceId, device.deviceId),
              ),
            ),
          ),
      ]);

      for (const group of groupRows) {
        groupNameById.set(group.id, group.name);
      }

      for (const alias of allAliases) {
        const list = aliasesByCanonicalId.get(alias.canonicalAppId) ?? [];
        list.push({
          source_type: alias.sourceType as SourceType,
          raw_identifier: alias.rawIdentifier,
        });
        aliasesByCanonicalId.set(alias.canonicalAppId, list);
      }

      const canonicalOverrideGroup = new Map<string, string>();
      const rawOverrideGroup = new Map<
        string,
        { sourceType: SourceType; rawIdentifier: string; appGroupId: string }
      >();

      // Apply global overrides first, then let device-specific overrides win.
      const sortedOverrides = [...overrideRows].sort((a, b) => {
        const aSpecific = a.deviceId !== null ? 1 : 0;
        const bSpecific = b.deviceId !== null ? 1 : 0;
        return aSpecific - bSpecific;
      });

      for (const override of sortedOverrides) {
        if (override.canonicalAppId !== null) {
          canonicalOverrideGroup.set(override.canonicalAppId, override.appGroupId);
        } else if (override.rawSourceType !== null && override.rawIdentifier !== null) {
          const key = `${override.rawSourceType}::${override.rawIdentifier.toLowerCase()}`;
          rawOverrideGroup.set(key, {
            sourceType: override.rawSourceType as SourceType,
            rawIdentifier: override.rawIdentifier,
            appGroupId: override.appGroupId,
          });
        }
      }

      const targetGroupSet = new Set(groupLimitIds);

      for (const app of allCanonicalApps) {
        canonicalNameById.set(app.id, app.name);
        const effectiveGroupId = canonicalOverrideGroup.get(app.id) ?? app.defaultGroupId;
        if (!targetGroupSet.has(effectiveGroupId)) {
          continue;
        }

        const appAliasList = aliasesByCanonicalId.get(app.id) ?? [];
        const bucket = identifiersByGroupId.get(effectiveGroupId) ?? [];

        for (const alias of appAliasList) {
          const key = `${alias.source_type}::${alias.raw_identifier.toLowerCase()}`;
          if (rawOverrideGroup.has(key)) {
            continue;
          }
          bucket.push(alias);
        }

        identifiersByGroupId.set(effectiveGroupId, bucket);
      }

      for (const rawOverride of rawOverrideGroup.values()) {
        if (!targetGroupSet.has(rawOverride.appGroupId)) {
          continue;
        }
        const bucket = identifiersByGroupId.get(rawOverride.appGroupId) ?? [];
        bucket.push({
          source_type: rawOverride.sourceType,
          raw_identifier: rawOverride.rawIdentifier,
        });
        identifiersByGroupId.set(rawOverride.appGroupId, bucket);
      }
    } else if (hasCanonicalLimits) {
      const [canonicalRows, aliasRows] = await Promise.all([
        this.db
          .select({ id: canonicalApps.id, name: canonicalApps.name })
          .from(canonicalApps)
          .where(inArray(canonicalApps.id, canonicalLimitAppIds)),
        this.db
          .select({
            canonicalAppId: appAliases.canonicalAppId,
            sourceType: appAliases.sourceType,
            rawIdentifier: appAliases.rawIdentifier,
          })
          .from(appAliases)
          .where(inArray(appAliases.canonicalAppId, canonicalLimitAppIds)),
      ]);

      for (const app of canonicalRows) {
        canonicalNameById.set(app.id, app.name);
      }

      for (const alias of aliasRows) {
        const list = aliasesByCanonicalId.get(alias.canonicalAppId) ?? [];
        list.push({
          source_type: alias.sourceType as SourceType,
          raw_identifier: alias.rawIdentifier,
        });
        aliasesByCanonicalId.set(alias.canonicalAppId, list);
      }
    }

    return limits.map((limit): ActiveLimitSnapshot => {
      if (limit.rawSourceType !== null && limit.rawIdentifier !== null) {
        return {
          limit_id: limit.id,
          label: limit.rawIdentifier,
          daily_limit_sec: limit.dailyLimitSec,
          reminder_interval_sec: limit.reminderIntervalSec,
          matched_identifiers: [
            {
              source_type: limit.rawSourceType as SourceType,
              raw_identifier: limit.rawIdentifier,
            },
          ],
        };
      }

      if (limit.canonicalAppId !== null) {
        return {
          limit_id: limit.id,
          label: canonicalNameById.get(limit.canonicalAppId) ?? "Application",
          daily_limit_sec: limit.dailyLimitSec,
          reminder_interval_sec: limit.reminderIntervalSec,
          matched_identifiers: this.deduplicateAndSortIdentifiers(
            aliasesByCanonicalId.get(limit.canonicalAppId) ?? [],
          ),
        };
      }

      const groupId = limit.appGroupId ?? "";
      return {
        limit_id: limit.id,
        label: groupNameById.get(groupId) ?? "Group",
        daily_limit_sec: limit.dailyLimitSec,
        reminder_interval_sec: limit.reminderIntervalSec,
        matched_identifiers: this.deduplicateAndSortIdentifiers(
          identifiersByGroupId.get(groupId) ?? [],
        ),
      };
    });
  }

  private deduplicateAndSortIdentifiers(items: IdentifierMatcher[]): IdentifierMatcher[] {
    const unique = new Map<string, IdentifierMatcher>();
    for (const item of items) {
      const key = `${item.source_type}::${item.raw_identifier.toLowerCase()}`;
      if (!unique.has(key)) {
        unique.set(key, item);
      }
    }

    return [...unique.values()].sort((a, b) => {
      if (a.source_type !== b.source_type) {
        return a.source_type.localeCompare(b.source_type);
      }
      return a.raw_identifier.localeCompare(b.raw_identifier);
    });
  }
}
