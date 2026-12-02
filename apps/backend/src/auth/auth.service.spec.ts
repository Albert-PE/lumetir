import { ConflictException, UnauthorizedException } from "@nestjs/common";
import type { JwtService } from "@nestjs/jwt";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../common/crypto/token-hash";
import { parseEnv } from "../config/env.schema";
import type { DrizzleDb } from "../database/database.module";
import { AuthService } from "./auth.service";
import type { PasswordService } from "./password.service";

const testEnv = parseEnv({
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://lumetir:local-test-password@127.0.0.1:5432/lumetir",
  JWT_ACCESS_SECRET: "auth-service-unit-test-access-secret-0001",
  JWT_ACCESS_TTL: "15m",
  JWT_REFRESH_SECRET: "auth-service-unit-test-refresh-secret-0001",
  JWT_REFRESH_TTL: "30d",
  CORS_ORIGIN: "http://localhost:5173",
  COOKIE_SECURE: "false",
  COOKIE_SAME_SITE: "lax",
});

function createSelectChain<T>(rows: T[]) {
  return {
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue(rows),
      }),
    }),
  };
}

describe("AuthService", () => {
  let jwtService: { signAsync: ReturnType<typeof vi.fn> };
  let passwordService: {
    hashPassword: ReturnType<typeof vi.fn>;
    verifyPassword: ReturnType<typeof vi.fn>;
    verifyDummyPassword: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    jwtService = {
      signAsync: vi.fn().mockResolvedValue("signed-access-jwt"),
    };
    passwordService = {
      hashPassword: vi.fn().mockResolvedValue("hashed-argon2id-value"),
      verifyPassword: vi.fn().mockResolvedValue(true),
      verifyDummyPassword: vi.fn().mockResolvedValue(undefined),
    };
  });

  it("throws ConflictException (409) when registering a duplicate email", async () => {
    const pgDuplicateError = Object.assign(new Error("duplicate key"), {
      cause: { code: "23505" },
    });

    const db = {
      transaction: vi.fn().mockRejectedValue(pgDuplicateError),
    } as unknown as DrizzleDb;

    const service = new AuthService(
      db,
      testEnv,
      jwtService as unknown as JwtService,
      passwordService as unknown as PasswordService,
    );

    await expect(
      service.register({ email: "user@example.com", password: "a-very-strong-password-123" }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("runs verifyDummyPassword and rejects with 401 when logging in with an unknown email", async () => {
    const db = {
      select: vi.fn().mockReturnValue(createSelectChain([])),
    } as unknown as DrizzleDb;

    const service = new AuthService(
      db,
      testEnv,
      jwtService as unknown as JwtService,
      passwordService as unknown as PasswordService,
    );

    await expect(
      service.login({ email: "Unknown@Example.com", password: "some-password-attempt" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(passwordService.verifyDummyPassword).toHaveBeenCalledWith("some-password-attempt");
    expect(passwordService.verifyPassword).not.toHaveBeenCalled();
  });

  it("rejects login with 401 when password verification fails", async () => {
    passwordService.verifyPassword.mockResolvedValue(false);

    const db = {
      select: vi.fn().mockReturnValue(
        createSelectChain([
          {
            id: "01950000-0000-7000-8000-000000000001",
            email: "user@example.com",
            passwordHash: "stored-hash",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
          },
        ]),
      ),
    } as unknown as DrizzleDb;

    const service = new AuthService(
      db,
      testEnv,
      jwtService as unknown as JwtService,
      passwordService as unknown as PasswordService,
    );

    await expect(
      service.login({ email: "user@example.com", password: "wrong-password-1234" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(passwordService.verifyPassword).toHaveBeenCalledWith(
      "stored-hash",
      "wrong-password-1234",
    );
  });

  it("rotates a valid active refresh token inside a transaction", async () => {
    const rawToken = "lmt_rt_sample-valid-token-value";
    const tokenHash = sha256Hex(rawToken);
    const futureExpiry = new Date(Date.now() + 3_600_000);

    const txInsertedValues: unknown[] = [];
    const txUpdateSet = vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue({
        returning: vi.fn().mockResolvedValue([{ id: "01950000-0000-7000-8000-000000000010" }]),
      }),
    });

    const tx = {
      select: vi.fn().mockReturnValue(
        createSelectChain([
          {
            id: "01950000-0000-7000-8000-000000000001",
            email: "user@example.com",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
          },
        ]),
      ),
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockImplementation((vals: unknown) => {
          txInsertedValues.push(vals);
          return Promise.resolve(undefined);
        }),
      }),
      update: vi.fn().mockReturnValue({ set: txUpdateSet }),
    };

    const db = {
      select: vi.fn().mockReturnValue(
        createSelectChain([
          {
            id: "01950000-0000-7000-8000-000000000010",
            userId: "01950000-0000-7000-8000-000000000001",
            familyId: "01950000-0000-7000-8000-000000000099",
            tokenHash,
            expiresAt: futureExpiry,
            revokedAt: null,
            replacedById: null,
          },
        ]),
      ),
      transaction: vi.fn().mockImplementation(async (callback: (trx: typeof tx) => unknown) => {
        return callback(tx);
      }),
    } as unknown as DrizzleDb;

    const service = new AuthService(
      db,
      testEnv,
      jwtService as unknown as JwtService,
      passwordService as unknown as PasswordService,
    );

    const result = await service.refresh(rawToken);

    expect(result.response.access_token).toBe("signed-access-jwt");
    expect(result.response.expires_in_sec).toBe(900);
    expect(result.refreshToken).not.toBe(rawToken);
    expect(result.refreshToken.startsWith("lmt_rt_")).toBe(true);
    expect(txInsertedValues).toHaveLength(1);
    expect((txInsertedValues[0] as { familyId: string }).familyId).toBe(
      "01950000-0000-7000-8000-000000000099",
    );
    expect(txUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        revokedAt: expect.any(Date),
        replacedById: expect.any(String),
      }),
    );
  });

  it("revokes the entire token family and rejects with 401 when a revoked refresh token is replayed", async () => {
    const rawToken = "lmt_rt_replayed-revoked-token";
    const tokenHash = sha256Hex(rawToken);

    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn().mockReturnValue({ where: updateWhere });

    const db = {
      select: vi.fn().mockReturnValue(
        createSelectChain([
          {
            id: "01950000-0000-7000-8000-000000000010",
            userId: "01950000-0000-7000-8000-000000000001",
            familyId: "01950000-0000-7000-8000-000000000099",
            tokenHash,
            expiresAt: new Date(Date.now() + 3_600_000),
            revokedAt: new Date("2026-01-01T01:00:00.000Z"),
            replacedById: "01950000-0000-7000-8000-000000000012",
          },
        ]),
      ),
      update: vi.fn().mockReturnValue({ set: updateSet }),
    } as unknown as DrizzleDb;

    const service = new AuthService(
      db,
      testEnv,
      jwtService as unknown as JwtService,
      passwordService as unknown as PasswordService,
    );

    await expect(service.refresh(rawToken)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(db.update).toHaveBeenCalledTimes(1);
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ revokedAt: expect.any(Date) }),
    );
    expect(updateWhere).toHaveBeenCalledTimes(1);
  });

  it("rejects an already-expired unrotated refresh token with 401 without triggering family revocation", async () => {
    const rawToken = "lmt_rt_expired-unrotated-token";
    const tokenHash = sha256Hex(rawToken);
    const updateSpy = vi.fn();

    const db = {
      select: vi.fn().mockReturnValue(
        createSelectChain([
          {
            id: "01950000-0000-7000-8000-000000000015",
            userId: "01950000-0000-7000-8000-000000000001",
            familyId: "01950000-0000-7000-8000-000000000099",
            tokenHash,
            expiresAt: new Date(Date.now() - 60_000),
            revokedAt: new Date(Date.now() - 30_000),
            replacedById: null,
          },
        ]),
      ),
      update: updateSpy,
    } as unknown as DrizzleDb;

    const service = new AuthService(
      db,
      testEnv,
      jwtService as unknown as JwtService,
      passwordService as unknown as PasswordService,
    );

    await expect(service.refresh(rawToken)).rejects.toThrow("Refresh token has expired");
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("revokes an active refresh token on logout and ignores missing tokens gracefully", async () => {
    const rawToken = "lmt_rt_logout-active-token";
    const tokenHash = sha256Hex(rawToken);
    const updateWhere = vi.fn().mockResolvedValue(undefined);

    const db = {
      select: vi.fn().mockReturnValue(
        createSelectChain([
          {
            id: "01950000-0000-7000-8000-000000000011",
            tokenHash,
            revokedAt: null,
          },
        ]),
      ),
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({ where: updateWhere }),
      }),
    } as unknown as DrizzleDb;

    const service = new AuthService(
      db,
      testEnv,
      jwtService as unknown as JwtService,
      passwordService as unknown as PasswordService,
    );

    await expect(service.logout(undefined)).resolves.toBeUndefined();
    expect(db.select).not.toHaveBeenCalled();

    await expect(service.logout(rawToken)).resolves.toBeUndefined();
    expect(db.update).toHaveBeenCalledTimes(1);
    expect(updateWhere).toHaveBeenCalledTimes(1);
  });
});
