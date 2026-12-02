import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq, sql } from "drizzle-orm";
import { generateOpaqueToken, sha256Hex } from "../common/crypto/token-hash";
import { generateUuidV7 } from "../common/uuid";
import { DRIZZLE_DB, type DrizzleDb } from "../database/database.module";
import { devices, type PlatformType, userSettings } from "../database/schema";
import {
  type CreateDeviceRequest,
  type CreateDeviceResponse,
  DEVICE_TOKEN_PREFIX,
  type DeviceResponse,
  type UpdateDeviceRequest,
} from "./devices.schemas";

interface DeviceRow {
  id: string;
  name: string;
  platform: string;
  afkThresholdSec: number | null;
  revokedAt: Date | null;
  lastSyncAt: Date | null;
  createdAt: Date;
}

@Injectable()
export class DevicesService {
  constructor(@Inject(DRIZZLE_DB) private readonly db: DrizzleDb) {}

  async listDevices(userId: string): Promise<DeviceResponse[]> {
    const rows = await this.db
      .select({
        id: devices.id,
        name: devices.name,
        platform: devices.platform,
        afkThresholdSec: devices.afkThresholdSec,
        revokedAt: devices.revokedAt,
        lastSyncAt: devices.lastSyncAt,
        createdAt: devices.createdAt,
      })
      .from(devices)
      .where(eq(devices.userId, userId))
      .orderBy(desc(devices.createdAt));

    return rows.map((row) => this.toDeviceResponse(row));
  }

  async createDevice(userId: string, input: CreateDeviceRequest): Promise<CreateDeviceResponse> {
    const deviceId = generateUuidV7();
    const apiToken = generateOpaqueToken(DEVICE_TOKEN_PREFIX);
    const apiTokenHash = sha256Hex(apiToken);

    const [created] = await this.db
      .insert(devices)
      .values({
        id: deviceId,
        userId,
        name: input.name,
        platform: input.platform,
        apiTokenHash,
        afkThresholdSec: input.afk_threshold_sec ?? null,
      })
      .returning({
        id: devices.id,
        name: devices.name,
        platform: devices.platform,
        afkThresholdSec: devices.afkThresholdSec,
        revokedAt: devices.revokedAt,
        lastSyncAt: devices.lastSyncAt,
        createdAt: devices.createdAt,
      });

    return {
      device: this.toDeviceResponse(created),
      api_token: apiToken,
    };
  }

  async updateDevice(
    userId: string,
    deviceId: string,
    input: UpdateDeviceRequest,
  ): Promise<DeviceResponse> {
    const updateValues: Partial<{ name: string; afkThresholdSec: number | null }> = {};
    if (input.name !== undefined) {
      updateValues.name = input.name;
    }
    if (input.afk_threshold_sec !== undefined) {
      updateValues.afkThresholdSec = input.afk_threshold_sec;
    }

    const updated = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(devices)
        .set(updateValues)
        .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
        .returning({
          id: devices.id,
          name: devices.name,
          platform: devices.platform,
          afkThresholdSec: devices.afkThresholdSec,
          revokedAt: devices.revokedAt,
          lastSyncAt: devices.lastSyncAt,
          createdAt: devices.createdAt,
        });

      if (!row) {
        return null;
      }

      if (input.afk_threshold_sec !== undefined) {
        await tx
          .update(userSettings)
          .set({
            configVersion: sql`${userSettings.configVersion} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(userSettings.userId, userId));
      }

      return row;
    });

    if (!updated) {
      throw new NotFoundException("Device not found");
    }

    return this.toDeviceResponse(updated);
  }

  async revokeDevice(userId: string, deviceId: string): Promise<void> {
    const now = new Date();
    const [revoked] = await this.db
      .update(devices)
      .set({
        revokedAt: sql`COALESCE(${devices.revokedAt}, ${now})`,
      })
      .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
      .returning({ id: devices.id });

    if (!revoked) {
      throw new NotFoundException("Device not found");
    }
  }

  private toDeviceResponse(row: DeviceRow): DeviceResponse {
    return {
      id: row.id,
      name: row.name,
      platform: row.platform as PlatformType,
      afk_threshold_sec: row.afkThresholdSec,
      revoked_at: row.revokedAt ? row.revokedAt.toISOString() : null,
      last_sync_at: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
      created_at: row.createdAt.toISOString(),
    };
  }
}
