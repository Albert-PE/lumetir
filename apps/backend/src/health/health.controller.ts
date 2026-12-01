import { Controller, Get, Inject, ServiceUnavailableException } from "@nestjs/common";
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { Pool } from "pg";
import { PG_POOL } from "../database/database.module";

export interface HealthResponse {
  status: "ok" | "degraded";
  database: "up" | "down";
  timestamp: string;
}

@ApiTags("Health")
@SkipThrottle()
@Controller("health")
export class HealthController {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  @Get()
  @ApiOperation({ summary: "Service health check" })
  @ApiOkResponse({
    description: "Service is healthy and database is reachable",
  })
  @ApiServiceUnavailableResponse({
    description: "Database connectivity check failed",
  })
  async getHealth(): Promise<HealthResponse> {
    const timestamp = new Date().toISOString();
    try {
      await this.pool.query("SELECT 1");
      return {
        status: "ok",
        database: "up",
        timestamp,
      };
    } catch {
      const degraded: HealthResponse = {
        status: "degraded",
        database: "down",
        timestamp,
      };
      throw new ServiceUnavailableException(degraded);
    }
  }
}
