import { z } from "zod";
import { PLATFORM_TYPES, type PlatformType } from "../database/schema";

export const DEVICE_TOKEN_PREFIX = "lmt_dev_";

export const deviceIdParamSchema = z.uuid("deviceId must be a valid UUID");

export const createDeviceRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Device name must not be empty")
      .max(80, "Device name must be at most 80 characters"),
    platform: z.enum(PLATFORM_TYPES),
    afk_threshold_sec: z
      .number()
      .int("afk_threshold_sec must be an integer")
      .min(60, "afk_threshold_sec must be at least 60")
      .max(3600, "afk_threshold_sec must be at most 3600")
      .nullable()
      .optional(),
  })
  .strict();

export const updateDeviceRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Device name must not be empty")
      .max(80, "Device name must be at most 80 characters")
      .optional(),
    afk_threshold_sec: z
      .number()
      .int("afk_threshold_sec must be an integer")
      .min(60, "afk_threshold_sec must be at least 60")
      .max(3600, "afk_threshold_sec must be at most 3600")
      .nullable()
      .optional(),
  })
  .strict()
  .refine(
    (payload) => payload.name !== undefined || payload.afk_threshold_sec !== undefined,
    "At least one of name or afk_threshold_sec must be provided",
  );

export type CreateDeviceRequest = z.infer<typeof createDeviceRequestSchema>;
export type UpdateDeviceRequest = z.infer<typeof updateDeviceRequestSchema>;

export interface DeviceResponse {
  id: string;
  name: string;
  platform: PlatformType;
  afk_threshold_sec: number | null;
  revoked_at: string | null;
  last_sync_at: string | null;
  created_at: string;
}

export interface CreateDeviceResponse {
  device: DeviceResponse;
  api_token: string;
}
