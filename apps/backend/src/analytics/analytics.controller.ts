import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { CurrentUser } from "../auth/current-user.decorator";
import { type AuthenticatedUser, JwtAuthGuard } from "../auth/jwt-auth.guard";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { SOURCE_TYPES } from "../database/schema";
import {
  type AnalyticsRhythmQuery,
  analyticsRhythmQuerySchema,
  type AnalyticsRhythmResponse,
  type AnalyticsSummaryQuery,
  analyticsSummaryQuerySchema,
  type AnalyticsSummaryResponse,
} from "./analytics.schemas";
import { AnalyticsService } from "./analytics.service";

@ApiTags("Analytics")
@ApiBearerAuth("BearerAuth")
@UseGuards(JwtAuthGuard)
@Controller("analytics")
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get("summary")
  @ApiOperation({
    summary:
      "Get deduplicated screen time, period comparison, adaptive time series, group breakdown, and consolidated items",
  })
  @ApiQuery({ name: "from", required: true, type: String, description: "Start date (YYYY-MM-DD)" })
  @ApiQuery({ name: "to", required: true, type: String, description: "End date (YYYY-MM-DD)" })
  @ApiQuery({ name: "device_id", required: false, type: String, description: "Device UUID filter" })
  @ApiQuery({ name: "group_id", required: false, type: String, description: "Group UUID filter" })
  @ApiQuery({
    name: "uncategorized",
    required: false,
    enum: ["true", "false"],
    description: "Filter exclusively to uncategorized activity when true",
  })
  @ApiQuery({
    name: "canonical_app_id",
    required: false,
    type: String,
    description: "Canonical application UUID filter",
  })
  @ApiQuery({
    name: "source_type",
    required: false,
    enum: SOURCE_TYPES,
    description: "Source type (must be paired with raw_identifier)",
  })
  @ApiQuery({
    name: "raw_identifier",
    required: false,
    type: String,
    description: "Raw identifier (must be paired with source_type)",
  })
  @ApiQuery({
    name: "limit",
    required: false,
    type: Number,
    description: "Items page size (1..200, default 200)",
  })
  @ApiQuery({
    name: "offset",
    required: false,
    type: Number,
    description: "Items pagination offset (>= 0, default 0)",
  })
  @ApiQuery({
    name: "search",
    required: false,
    type: String,
    description: "Case-insensitive substring filter applied only to items[]",
  })
  @ApiOkResponse({ description: "Summary analytics payload" })
  @ApiBadRequestResponse({ description: "Validation or query filter error" })
  @ApiUnauthorizedResponse({ description: "Missing, invalid, or expired access token" })
  @ApiNotFoundResponse({
    description: "Referenced device_id, group_id, or canonical_app_id not found or not accessible",
  })
  async getSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(analyticsSummaryQuerySchema)) query: AnalyticsSummaryQuery,
  ): Promise<AnalyticsSummaryResponse> {
    return this.analyticsService.getSummary(user.userId, query);
  }

  @Get("rhythm")
  @ApiOperation({
    summary:
      "Get group-based focus blocks, context switching metrics, hourly heatmap, and single-day activity timeline",
  })
  @ApiQuery({ name: "from", required: true, type: String, description: "Start date (YYYY-MM-DD)" })
  @ApiQuery({ name: "to", required: true, type: String, description: "End date (YYYY-MM-DD)" })
  @ApiQuery({ name: "device_id", required: false, type: String, description: "Device UUID filter" })
  @ApiQuery({ name: "group_id", required: false, type: String, description: "Group UUID filter" })
  @ApiQuery({
    name: "uncategorized",
    required: false,
    enum: ["true", "false"],
    description: "Filter exclusively to uncategorized activity when true",
  })
  @ApiQuery({
    name: "canonical_app_id",
    required: false,
    type: String,
    description: "Canonical application UUID filter",
  })
  @ApiQuery({
    name: "source_type",
    required: false,
    enum: SOURCE_TYPES,
    description: "Source type (must be paired with raw_identifier)",
  })
  @ApiQuery({
    name: "raw_identifier",
    required: false,
    type: String,
    description: "Raw identifier (must be paired with source_type)",
  })
  @ApiQuery({
    name: "include_micro_sessions",
    required: false,
    enum: ["true", "false"],
    description: "Preserve < 15s timeline blocks when true (default false)",
  })
  @ApiOkResponse({ description: "Rhythm and focus analytics payload" })
  @ApiBadRequestResponse({ description: "Validation or query filter error" })
  @ApiUnauthorizedResponse({ description: "Missing, invalid, or expired access token" })
  @ApiNotFoundResponse({
    description: "Referenced device_id, group_id, or canonical_app_id not found or not accessible",
  })
  async getRhythm(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(analyticsRhythmQuerySchema)) query: AnalyticsRhythmQuery,
  ): Promise<AnalyticsRhythmResponse> {
    return this.analyticsService.getRhythm(user.userId, query);
  }
}
