import { type ExecutionContext, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { describe, expect, it } from "vitest";
import { parseEnv } from "../config/env.schema";
import { ACCESS_TOKEN_TYPE } from "./auth.constants";
import { JwtAuthGuard, type RequestWithUser } from "./jwt-auth.guard";

const ACCESS_SECRET = "jwt-auth-guard-unit-test-access-secret-0001";

const testEnv = parseEnv({
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://lumetir:local-test-password@127.0.0.1:5432/lumetir",
  JWT_ACCESS_SECRET: ACCESS_SECRET,
  JWT_ACCESS_TTL: "15m",
  JWT_REFRESH_SECRET: "jwt-auth-guard-unit-test-refresh-secret-0001",
  JWT_REFRESH_TTL: "30d",
  CORS_ORIGIN: "http://localhost:5173",
  COOKIE_SECURE: "false",
  COOKIE_SAME_SITE: "lax",
});

function createHttpContext(headers: Record<string, string | undefined>): {
  context: ExecutionContext;
  request: RequestWithUser;
} {
  const request = { headers } as unknown as RequestWithUser;
  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
  return { context, request };
}

function toBase64Url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

describe("JwtAuthGuard", () => {
  const jwtService = new JwtService();
  const guard = new JwtAuthGuard(jwtService, testEnv);

  it("accepts a valid HS256 access token and attaches user context", async () => {
    const token = await jwtService.signAsync(
      {
        sub: "01950000-0000-7000-8000-000000000001",
        email: "user@example.com",
        type: ACCESS_TOKEN_TYPE,
        jti: "01950000-0000-7000-8000-000000000099",
      },
      { secret: ACCESS_SECRET, algorithm: "HS256", expiresIn: 900 },
    );

    const { context, request } = createHttpContext({ authorization: `Bearer ${token}` });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toEqual({
      userId: "01950000-0000-7000-8000-000000000001",
      email: "user@example.com",
    });
  });

  it("rejects unsigned alg=none JWTs with 401", async () => {
    const forgedNoneToken = `${toBase64Url({ alg: "none", typ: "JWT" })}.${toBase64Url({
      sub: "01950000-0000-7000-8000-000000000001",
      email: "user@example.com",
      type: ACCESS_TOKEN_TYPE,
      jti: "01950000-0000-7000-8000-000000000099",
    })}.`;

    const { context } = createHttpContext({ authorization: `Bearer ${forgedNoneToken}` });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("rejects HS384 tokens signed with the same secret (strict HS256 pinning)", async () => {
    const hs384Token = await jwtService.signAsync(
      {
        sub: "01950000-0000-7000-8000-000000000001",
        email: "user@example.com",
        type: ACCESS_TOKEN_TYPE,
        jti: "01950000-0000-7000-8000-000000000099",
      },
      { secret: ACCESS_SECRET, algorithm: "HS384", expiresIn: 900 },
    );

    const { context } = createHttpContext({ authorization: `Bearer ${hs384Token}` });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("rejects tokens with an unexpected token type claim", async () => {
    const wrongTypeToken = await jwtService.signAsync(
      {
        sub: "01950000-0000-7000-8000-000000000001",
        email: "user@example.com",
        type: "refresh",
        jti: "01950000-0000-7000-8000-000000000099",
      },
      { secret: ACCESS_SECRET, algorithm: "HS256", expiresIn: 900 },
    );

    const { context } = createHttpContext({ authorization: `Bearer ${wrongTypeToken}` });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("rejects tokens signed with a different secret or missing Authorization header", async () => {
    const wrongSecretToken = await jwtService.signAsync(
      {
        sub: "01950000-0000-7000-8000-000000000001",
        email: "user@example.com",
        type: ACCESS_TOKEN_TYPE,
        jti: "01950000-0000-7000-8000-000000000099",
      },
      { secret: "completely-different-jwt-secret-value-0002", algorithm: "HS256", expiresIn: 900 },
    );

    const { context: wrongSecretCtx } = createHttpContext({
      authorization: `Bearer ${wrongSecretToken}`,
    });
    await expect(guard.canActivate(wrongSecretCtx)).rejects.toBeInstanceOf(UnauthorizedException);

    const { context: missingHeaderCtx } = createHttpContext({});
    await expect(guard.canActivate(missingHeaderCtx)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
