import { type ExecutionContext, UnauthorizedException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../common/crypto/token-hash";
import type { DrizzleDb } from "../database/database.module";
import { DeviceTokenGuard, type RequestWithDevice } from "./device-token.guard";

function createHttpContext(headers: Record<string, string | undefined>): {
  context: ExecutionContext;
  request: RequestWithDevice;
} {
  const request = { headers } as unknown as RequestWithDevice;
  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;

  return { context, request };
}

function createMockDbReturning(rows: unknown[]): DrizzleDb {
  return {
    select: vi.fn().mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue(rows),
        }),
      }),
    }),
  } as unknown as DrizzleDb;
}

describe("DeviceTokenGuard", () => {
  it("rejects requests missing the Authorization header", async () => {
    const guard = new DeviceTokenGuard(createMockDbReturning([]));
    const { context } = createHttpContext({});

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("rejects requests with a non-Bearer Authorization scheme", async () => {
    const guard = new DeviceTokenGuard(createMockDbReturning([]));
    const { context } = createHttpContext({ authorization: "Basic dXNlcjpwYXNz" });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("rejects unknown device tokens", async () => {
    const guard = new DeviceTokenGuard(createMockDbReturning([]));
    const { context } = createHttpContext({ authorization: "Bearer lmt_dev_unknown-token" });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("rejects revoked devices even when the token hash matches", async () => {
    const rawToken = "lmt_dev_revoked-device-token";
    const db = createMockDbReturning([
      {
        id: "01950000-0000-7000-8000-000000000020",
        userId: "01950000-0000-7000-8000-000000000001",
        name: "Revoked-PC",
        platform: "windows",
        apiTokenHash: sha256Hex(rawToken),
        afkThresholdSec: null,
        revokedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]);

    const guard = new DeviceTokenGuard(db);
    const { context } = createHttpContext({ authorization: `Bearer ${rawToken}` });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("authenticates an active device and attaches device context to the request", async () => {
    const rawToken = "lmt_dev_active-device-token";
    const db = createMockDbReturning([
      {
        id: "01950000-0000-7000-8000-000000000021",
        userId: "01950000-0000-7000-8000-000000000001",
        name: "Work-PC",
        platform: "windows",
        apiTokenHash: sha256Hex(rawToken),
        afkThresholdSec: 180,
        revokedAt: null,
      },
    ]);

    const guard = new DeviceTokenGuard(db);
    const { context, request } = createHttpContext({ authorization: `Bearer ${rawToken}` });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.device).toEqual({
      deviceId: "01950000-0000-7000-8000-000000000021",
      userId: "01950000-0000-7000-8000-000000000001",
      name: "Work-PC",
      platform: "windows",
      afkThresholdSec: 180,
    });
  });
});
