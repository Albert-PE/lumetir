import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { and, eq, isNull } from "drizzle-orm";
import { generateOpaqueToken, sha256Hex, timingSafeEqualHex } from "../common/crypto/token-hash";
import { parseDurationToMs, parseDurationToSeconds } from "../common/utils/duration";
import { extractPgErrorCode, PG_UNIQUE_VIOLATION } from "../common/utils/pg-error";
import { generateUuidV7 } from "../common/uuid";
import { APP_ENV } from "../config/env.module";
import type { AppEnv } from "../config/env.schema";
import { DRIZZLE_DB, type DrizzleDb } from "../database/database.module";
import { refreshTokens, users, userSettings } from "../database/schema";
import { ACCESS_TOKEN_TYPE, REFRESH_TOKEN_PREFIX } from "./auth.constants";
import type {
  AuthResponse,
  LoginRequest,
  RegisterRequest,
  UserProfileResponse,
} from "./auth.schemas";
import type { AccessTokenPayload } from "./jwt-auth.guard";
import { PasswordService } from "./password.service";

export interface AuthSessionResult {
  response: AuthResponse;
  refreshToken: string;
  refreshTokenMaxAgeMs: number;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: DrizzleDb,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly jwtService: JwtService,
    private readonly passwordService: PasswordService,
  ) {}

  async register(input: RegisterRequest): Promise<AuthSessionResult> {
    const email = input.email.trim().toLowerCase();
    const passwordHash = await this.passwordService.hashPassword(input.password);

    const userId = generateUuidV7();
    const familyId = generateUuidV7();
    const refreshTokenId = generateUuidV7();
    const refreshToken = generateOpaqueToken(REFRESH_TOKEN_PREFIX);
    const refreshTokenHash = sha256Hex(refreshToken);
    const refreshTtlMs = parseDurationToMs(this.env.JWT_REFRESH_TTL);
    const refreshExpiresAt = new Date(Date.now() + refreshTtlMs);

    let createdUser: { id: string; email: string; createdAt: Date };
    try {
      createdUser = await this.db.transaction(async (tx) => {
        const [insertedUser] = await tx
          .insert(users)
          .values({
            id: userId,
            email,
            passwordHash,
          })
          .returning({
            id: users.id,
            email: users.email,
            createdAt: users.createdAt,
          });

        await tx.insert(userSettings).values({
          userId: insertedUser.id,
          timezone: "UTC",
          weekStartDay: 1,
          captureWindowTitles: false,
          afkThresholdSec: 300,
          focusMinBlockSec: 1500,
          focusGraceSec: 60,
          configVersion: 1,
        });

        await tx.insert(refreshTokens).values({
          id: refreshTokenId,
          userId: insertedUser.id,
          familyId,
          tokenHash: refreshTokenHash,
          expiresAt: refreshExpiresAt,
        });

        return insertedUser;
      });
    } catch (error) {
      if (extractPgErrorCode(error) === PG_UNIQUE_VIOLATION) {
        throw new ConflictException("An account with this email already exists");
      }
      throw error;
    }

    const { accessToken, expiresInSec } = await this.issueAccessToken(
      createdUser.id,
      createdUser.email,
    );

    return {
      response: {
        access_token: accessToken,
        expires_in_sec: expiresInSec,
        user: this.toUserProfile(createdUser),
      },
      refreshToken,
      refreshTokenMaxAgeMs: refreshTtlMs,
    };
  }

  async login(input: LoginRequest): Promise<AuthSessionResult> {
    const email = input.email.trim().toLowerCase();
    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        passwordHash: users.passwordHash,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (!user) {
      await this.passwordService.verifyDummyPassword(input.password);
      throw new UnauthorizedException("Invalid email or password");
    }

    const passwordValid = await this.passwordService.verifyPassword(
      user.passwordHash,
      input.password,
    );
    if (!passwordValid) {
      throw new UnauthorizedException("Invalid email or password");
    }

    const familyId = generateUuidV7();
    const refreshTokenId = generateUuidV7();
    const refreshToken = generateOpaqueToken(REFRESH_TOKEN_PREFIX);
    const refreshTokenHash = sha256Hex(refreshToken);
    const refreshTtlMs = parseDurationToMs(this.env.JWT_REFRESH_TTL);
    const refreshExpiresAt = new Date(Date.now() + refreshTtlMs);

    await this.db.insert(refreshTokens).values({
      id: refreshTokenId,
      userId: user.id,
      familyId,
      tokenHash: refreshTokenHash,
      expiresAt: refreshExpiresAt,
    });

    const { accessToken, expiresInSec } = await this.issueAccessToken(user.id, user.email);

    return {
      response: {
        access_token: accessToken,
        expires_in_sec: expiresInSec,
        user: this.toUserProfile(user),
      },
      refreshToken,
      refreshTokenMaxAgeMs: refreshTtlMs,
    };
  }

  async refresh(rawRefreshToken: string | undefined): Promise<AuthSessionResult> {
    if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
      throw new UnauthorizedException("Missing refresh token");
    }

    const candidateHash = sha256Hex(rawRefreshToken);
    const [tokenRow] = await this.db
      .select({
        id: refreshTokens.id,
        userId: refreshTokens.userId,
        familyId: refreshTokens.familyId,
        tokenHash: refreshTokens.tokenHash,
        expiresAt: refreshTokens.expiresAt,
        revokedAt: refreshTokens.revokedAt,
        replacedById: refreshTokens.replacedById,
      })
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, candidateHash))
      .limit(1);

    if (!tokenRow || !timingSafeEqualHex(tokenRow.tokenHash, candidateHash)) {
      throw new UnauthorizedException("Invalid refresh token");
    }

    const now = new Date();

    if (tokenRow.revokedAt !== null && tokenRow.replacedById !== null) {
      await this.revokeTokenFamily(tokenRow.familyId, now);
      this.logger.warn(
        `Refresh token reuse detected for user ${tokenRow.userId} (family ${tokenRow.familyId}); revoked entire token family`,
      );
      throw new UnauthorizedException("Refresh token has been revoked");
    }

    if (tokenRow.expiresAt.getTime() <= now.getTime()) {
      if (tokenRow.revokedAt === null) {
        await this.db
          .update(refreshTokens)
          .set({ revokedAt: now })
          .where(and(eq(refreshTokens.id, tokenRow.id), isNull(refreshTokens.revokedAt)));
      }
      throw new UnauthorizedException("Refresh token has expired");
    }

    if (tokenRow.revokedAt !== null) {
      await this.revokeTokenFamily(tokenRow.familyId, now);
      this.logger.warn(
        `Refresh token reuse detected for user ${tokenRow.userId} (family ${tokenRow.familyId}); revoked entire token family`,
      );
      throw new UnauthorizedException("Refresh token has been revoked");
    }

    const refreshTtlMs = parseDurationToMs(this.env.JWT_REFRESH_TTL);
    const newRefreshToken = generateOpaqueToken(REFRESH_TOKEN_PREFIX);
    const newRefreshTokenHash = sha256Hex(newRefreshToken);
    const newTokenId = generateUuidV7();
    const newExpiresAt = new Date(now.getTime() + refreshTtlMs);

    const rotationResult = await this.db.transaction(async (tx) => {
      const [user] = await tx
        .select({
          id: users.id,
          email: users.email,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, tokenRow.userId))
        .limit(1);

      if (!user) {
        return { status: "user_missing" as const };
      }

      // Insert the replacement row first so replaced_by_id satisfies the self-FK cleanly.
      await tx.insert(refreshTokens).values({
        id: newTokenId,
        userId: user.id,
        familyId: tokenRow.familyId,
        tokenHash: newRefreshTokenHash,
        expiresAt: newExpiresAt,
      });

      const [revokedOld] = await tx
        .update(refreshTokens)
        .set({
          revokedAt: now,
          replacedById: newTokenId,
        })
        .where(and(eq(refreshTokens.id, tokenRow.id), isNull(refreshTokens.revokedAt)))
        .returning({ id: refreshTokens.id });

      if (!revokedOld) {
        // Concurrent rotation race: another request already consumed this token.
        await tx
          .update(refreshTokens)
          .set({ revokedAt: now })
          .where(
            and(eq(refreshTokens.familyId, tokenRow.familyId), isNull(refreshTokens.revokedAt)),
          );
        return { status: "reused_concurrently" as const };
      }

      return { status: "rotated" as const, user };
    });

    if (rotationResult.status === "user_missing") {
      throw new UnauthorizedException("User account no longer exists");
    }

    if (rotationResult.status === "reused_concurrently") {
      this.logger.warn(
        `Concurrent refresh token reuse detected for user ${tokenRow.userId} (family ${tokenRow.familyId}); revoked entire token family`,
      );
      throw new UnauthorizedException("Refresh token has been revoked");
    }

    const { accessToken, expiresInSec } = await this.issueAccessToken(
      rotationResult.user.id,
      rotationResult.user.email,
    );

    return {
      response: {
        access_token: accessToken,
        expires_in_sec: expiresInSec,
        user: this.toUserProfile(rotationResult.user),
      },
      refreshToken: newRefreshToken,
      refreshTokenMaxAgeMs: refreshTtlMs,
    };
  }

  async logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
      return;
    }

    const candidateHash = sha256Hex(rawRefreshToken);
    const [tokenRow] = await this.db
      .select({
        id: refreshTokens.id,
        tokenHash: refreshTokens.tokenHash,
        revokedAt: refreshTokens.revokedAt,
      })
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, candidateHash))
      .limit(1);

    if (
      tokenRow &&
      timingSafeEqualHex(tokenRow.tokenHash, candidateHash) &&
      tokenRow.revokedAt === null
    ) {
      await this.db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.id, tokenRow.id), isNull(refreshTokens.revokedAt)));
    }
  }

  async getProfile(userId: string): Promise<UserProfileResponse> {
    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      throw new UnauthorizedException("Authenticated user no longer exists");
    }

    return this.toUserProfile(user);
  }

  private async revokeTokenFamily(familyId: string, revokedAt: Date): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revokedAt })
      .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)));
  }

  private async issueAccessToken(
    userId: string,
    email: string,
  ): Promise<{ accessToken: string; expiresInSec: number }> {
    const expiresInSec = parseDurationToSeconds(this.env.JWT_ACCESS_TTL);
    const payload: AccessTokenPayload = {
      sub: userId,
      email,
      type: ACCESS_TOKEN_TYPE,
      jti: generateUuidV7(),
    };

    const accessToken = await this.jwtService.signAsync(payload, {
      secret: this.env.JWT_ACCESS_SECRET,
      algorithm: "HS256",
      expiresIn: expiresInSec,
    });

    return { accessToken, expiresInSec };
  }

  private toUserProfile(user: { id: string; email: string; createdAt: Date }): UserProfileResponse {
    return {
      id: user.id,
      email: user.email,
      created_at: user.createdAt.toISOString(),
    };
  }
}
