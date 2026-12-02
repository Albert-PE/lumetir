import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AnalyticsController } from "./analytics.controller";
import { AnalyticsRepository } from "./analytics.repository";
import { AnalyticsService } from "./analytics.service";
import { FocusEngineService } from "./focus-engine.service";
import { TimelineBuilderService } from "./timeline-builder.service";

@Module({
  imports: [AuthModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsRepository, FocusEngineService, TimelineBuilderService, AnalyticsService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
