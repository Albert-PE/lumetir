import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Request } from "express";
import { sha256Hex, timingSafeEqualHex } from "../common/crypto/token-hash";
import { extractBearerToken } from "../common/utils/bearer";
import { DRIZZLE_DB, type DrizzleDb } from "../database/database.module";
import { devices, type PlatformType } from "../database/schema";

export interface AuthenticatedDevice {
  deviceId: string;
  userId: string;
  name: string;
  platform: PlatformType;
  afkThresholdSec: number | null;
}

export interface RequestWithDevice extends Request {
  device?: AuthenticatedDevice;
}

@Injectable()
export class DeviceTokenGuard implements CanActivate {
  constructor(@Inject(DRIZZLE_DB) private readonly db: DrizzleDb) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithDevice>();
    const rawToken = extractBearerToken(request.headers.authorization);
    if (!rawToken) {
      throw new UnauthorizedException("Missing or malformed Bearer device token");
    }

    const candidateHash = sha256Hex(rawToken);
    const [device] = await this.db
      .select({
        id: devices.id,
        userId: devices.userId,
        name: devices.name,
        platform: devices.platform,
        apiTokenHash: devices.apiTokenHash,
        afkThresholdSec: devices.afkThresholdSec,
        revokedAt: devices.revokedAt,
      })
      .from(devices)
      .where(eq(devices.apiTokenHash, candidateHash))
      .limit(1);

    if (
      !device ||
      !timingSafeEqualHex(device.apiTokenHash, candidateHash) ||
      device.revokedAt !== null
    ) {
      throw new UnauthorizedException("Invalid or revoked device token");
    }

    request.device = {
      deviceId: device.id,
      userId: device.userId,
      name: device.name,
      platform: device.platform as PlatformType,
      afkThresholdSec: device.afkThresholdSec,
    };

    return true;
  }
}
