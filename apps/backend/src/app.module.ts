import { type DynamicModule, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { LoggerModule } from "nestjs-pino";
import { AnalyticsModule } from "./analytics/analytics.module";
import { AuthModule } from "./auth/auth.module";
import { CatalogModule } from "./catalog/catalog.module";
import { createNestPinoParams } from "./common/logging/logger.config";
import { APP_ENV, EnvModule } from "./config/env.module";
import type { AppEnv } from "./config/env.schema";
import { DatabaseModule } from "./database/database.module";
import { DevicesModule } from "./devices/devices.module";
import { HealthModule } from "./health/health.module";
import { IngestionModule } from "./ingestion/ingestion.module";

@Module({})
export class AppModule {
  static forRoot(envOverrides?: Record<string, unknown>): DynamicModule {
    return {
      module: AppModule,
      imports: [
        EnvModule.forRoot(envOverrides),
        LoggerModule.forRootAsync({
          inject: [APP_ENV],
          useFactory: (env: AppEnv) => createNestPinoParams(env),
        }),
        ThrottlerModule.forRootAsync({
          inject: [APP_ENV],
          useFactory: (env: AppEnv) => [
            {
              ttl: env.THROTTLE_TTL_MS,
              limit: env.THROTTLE_LIMIT,
            },
          ],
        }),
        DatabaseModule,
        HealthModule,
        CatalogModule,
        AuthModule,
        DevicesModule,
        IngestionModule,
        AnalyticsModule,
      ],
      providers: [
        {
          provide: APP_GUARD,
          useClass: ThrottlerGuard,
        },
      ],
    };
  }
}
