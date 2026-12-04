import { Injectable, Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { inclusiveCalendarDaySpan, shiftCalendarDate } from "./analytics.constants";
import {
  type AnalyticsQueryScope,
  AnalyticsRepository,
  type UserAnalyticsSettings,
} from "./analytics.repository";
import {
  type AnalyticsDailyPoint,
  type AnalyticsHourlyPoint,
  type AnalyticsRhythmQuery,
  type AnalyticsRhythmResponse,
  type AnalyticsSummaryQuery,
  type AnalyticsSummaryResponse,
  type AnalyticsTargetFilter,
  extractTargetFilter,
} from "./analytics.schemas";
import { FocusEngineService } from "./focus-engine.service";
import { TimelineBuilderService } from "./timeline-builder.service";

@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);

  constructor(
    private readonly repository: AnalyticsRepository,
    private readonly focusEngine: FocusEngineService,
    private readonly timelineBuilder: TimelineBuilderService,
  ) {}

  async getSummary(
    userId: string,
    query: AnalyticsSummaryQuery,
  ): Promise<AnalyticsSummaryResponse> {
    const targetFilter = extractTargetFilter(query);
    const settings = await this.loadSettingsAndVerifyFilters(userId, query.device_id, targetFilter);
    const timezone = this.resolveEffectiveTimezone(settings.timezone, userId);

    const spanDays = inclusiveCalendarDaySpan(query.from, query.to);
    const prevFrom = shiftCalendarDate(query.from, -spanDays);
    const prevTo = shiftCalendarDate(query.from, -1);
    const isSingleDay = query.from === query.to;

    const currentScope: AnalyticsQueryScope = {
      userId,
      from: query.from,
      to: query.to,
      timezone,
      deviceId: query.device_id,
      targetFilter,
    };

    const previousScope: AnalyticsQueryScope = {
      userId,
      from: prevFrom,
      to: prevTo,
      timezone,
      deviceId: query.device_id,
      targetFilter,
    };

    const [currentTotals, prevTotalActiveSec, timeSeries, groups, itemsResult] = await Promise.all([
      this.repository.getPeriodTotals(currentScope),
      this.repository.getPeriodActiveSec(previousScope),
      isSingleDay
        ? this.repository
            .getHourlyBreakdown(currentScope)
            .then((hourly): { hourly: AnalyticsHourlyPoint[]; daily: null } => ({
              hourly,
              daily: null,
            }))
        : this.repository
            .getDailyBreakdown(currentScope)
            .then((daily): { hourly: null; daily: AnalyticsDailyPoint[] } => ({
              hourly: null,
              daily,
            })),
      this.repository.getGroupBreakdown(currentScope),
      this.repository.getConsolidatedItems(currentScope, {
        limit: query.limit,
        offset: query.offset,
        search: query.search,
      }),
    ]);

    const deltaSec = currentTotals.totalActiveSec - prevTotalActiveSec;
    const deltaPct = this.computeDeltaPct(currentTotals.totalActiveSec, prevTotalActiveSec);

    return {
      from: query.from,
      to: query.to,
      timezone,
      total_active_sec: currentTotals.totalActiveSec,
      raw_total_sec: currentTotals.rawTotalSec,
      overlap_sec: currentTotals.overlapSec,
      previous_period: {
        from: prevFrom,
        to: prevTo,
        total_active_sec: prevTotalActiveSec,
        delta_sec: deltaSec,
        delta_pct: deltaPct,
      },
      hourly_breakdown: timeSeries.hourly,
      daily_breakdown: timeSeries.daily,
      groups,
      items: itemsResult.items,
      total_items_count: itemsResult.totalItemsCount,
      limit: query.limit,
      offset: query.offset,
      has_more: query.offset + itemsResult.items.length < itemsResult.totalItemsCount,
    };
  }

  async getRhythm(userId: string, query: AnalyticsRhythmQuery): Promise<AnalyticsRhythmResponse> {
    const targetFilter = extractTargetFilter(query);
    const settings = await this.loadSettingsAndVerifyFilters(userId, query.device_id, targetFilter);
    const timezone = this.resolveEffectiveTimezone(settings.timezone, userId);

    const heatmapScope: AnalyticsQueryScope = {
      userId,
      from: query.from,
      to: query.to,
      timezone,
      deviceId: query.device_id,
      targetFilter,
    };

    const isSingleDay = query.from === query.to;

    const [clippedSessions, hourlyHeatmap] = await Promise.all([
      this.repository.getClippedSessionsForRhythm({
        userId,
        from: query.from,
        to: query.to,
        timezone,
        deviceId: query.device_id,
        captureWindowTitles: settings.captureWindowTitles && isSingleDay,
      }),
      this.repository.getHourlyHeatmap(heatmapScope),
    ]);

    const focusResult = this.focusEngine.analyze(clippedSessions, {
      focusMinBlockSec: settings.focusMinBlockSec,
      focusGraceSec: settings.focusGraceSec,
      targetFilter,
    });

    const timeline = isSingleDay
      ? this.timelineBuilder.build(clippedSessions, {
          date: query.from,
          includeMicroSessions: query.include_micro_sessions,
          captureWindowTitles: settings.captureWindowTitles,
          targetFilter,
        })
      : null;

    return {
      from: query.from,
      to: query.to,
      timezone,
      total_focus_sec: focusResult.totalFocusSec,
      longest_focus_block_sec: focusResult.longestFocusBlockSec,
      context_switches: focusResult.contextSwitches,
      focus_blocks: focusResult.focusBlocks,
      hourly_heatmap: hourlyHeatmap,
      timeline,
    };
  }

  private async loadSettingsAndVerifyFilters(
    userId: string,
    deviceId: string | undefined,
    targetFilter: AnalyticsTargetFilter,
  ): Promise<UserAnalyticsSettings> {
    const [settings, deviceValid, groupValid, canonicalAppValid] = await Promise.all([
      this.repository.getUserSettings(userId),
      deviceId !== undefined
        ? this.repository.userOwnsDevice(userId, deviceId)
        : Promise.resolve(true),
      targetFilter.kind === "group"
        ? this.repository.userCanAccessGroup(userId, targetFilter.groupId)
        : Promise.resolve(true),
      targetFilter.kind === "canonical_app"
        ? this.repository.canonicalAppExists(targetFilter.canonicalAppId)
        : Promise.resolve(true),
    ]);

    if (!settings) {
      throw new UnauthorizedException("User settings not found for authenticated user");
    }
    if (!deviceValid) {
      throw new NotFoundException("Device not found");
    }
    if (!groupValid) {
      throw new NotFoundException("Application group not found");
    }
    if (!canonicalAppValid) {
      throw new NotFoundException("Canonical application not found");
    }

    return settings;
  }

  private resolveEffectiveTimezone(rawTimezone: string, userId: string): string {
    const trimmed = rawTimezone.trim();
    if (trimmed.length === 0 || /^[+-]/.test(trimmed)) {
      this.logger.warn(
        `Invalid IANA timezone "${rawTimezone}" stored in user_settings for user ${userId}; falling back to UTC`,
      );
      return "UTC";
    }

    try {
      const resolved = new Intl.DateTimeFormat(undefined, { timeZone: trimmed }).resolvedOptions()
        .timeZone;
      if (!resolved || /^[+-]/.test(resolved)) {
        throw new RangeError("Bare offset timezone is not supported by PostgreSQL AT TIME ZONE");
      }
      return trimmed;
    } catch {
      this.logger.warn(
        `Invalid IANA timezone "${rawTimezone}" stored in user_settings for user ${userId}; falling back to UTC`,
      );
      return "UTC";
    }
  }

  private computeDeltaPct(currentSec: number, previousSec: number): number | null {
    if (previousSec <= 0) {
      return null;
    }
    const pct = Number((((currentSec - previousSec) / previousSec) * 100).toFixed(1));
    return Object.is(pct, -0) ? 0 : pct;
  }
}
