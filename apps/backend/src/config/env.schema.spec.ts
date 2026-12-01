import { describe, expect, it } from "vitest";
import { parseEnv } from "./env.schema";

const validDevEnv = {
  NODE_ENV: "development",
  API_HOST: "127.0.0.1",
  API_PORT: "3000",
  LOG_LEVEL: "debug",
  DATABASE_URL: "postgresql://lumetir:CHANGE_ME_LOCAL_POSTGRES_PASSWORD@127.0.0.1:5432/lumetir",
  JWT_ACCESS_SECRET: "CHANGE_ME_JWT_ACCESS_SECRET_MIN_64_CHARS",
  JWT_ACCESS_TTL: "15m",
  JWT_REFRESH_SECRET: "CHANGE_ME_JWT_REFRESH_SECRET_MIN_64_CHARS",
  JWT_REFRESH_TTL: "30d",
  CORS_ORIGIN: "http://localhost:5173, https://app.lumetir.local",
  COOKIE_SECURE: "false",
  COOKIE_SAME_SITE: "lax",
  THROTTLE_TTL_MS: "60000",
  THROTTLE_LIMIT: "120",
};

describe("parseEnv", () => {
  it("parses valid development environment and splits CORS origins", () => {
    const parsed = parseEnv(validDevEnv);

    expect(parsed.NODE_ENV).toBe("development");
    expect(parsed.API_PORT).toBe(3000);
    expect(parsed.COOKIE_SECURE).toBe(false);
    expect(parsed.CORS_ORIGINS).toEqual(["http://localhost:5173", "https://app.lumetir.local"]);
    expect(parsed.THROTTLE_TTL_MS).toBe(60000);
    expect(parsed.THROTTLE_LIMIT).toBe(120);
  });

  it("correctly parses string boolean values without truthy coercion bugs", () => {
    expect(parseEnv({ ...validDevEnv, COOKIE_SECURE: "true" }).COOKIE_SECURE).toBe(true);
    expect(parseEnv({ ...validDevEnv, COOKIE_SECURE: "1" }).COOKIE_SECURE).toBe(true);
    expect(parseEnv({ ...validDevEnv, COOKIE_SECURE: "false" }).COOKIE_SECURE).toBe(false);
    expect(parseEnv({ ...validDevEnv, COOKIE_SECURE: "0" }).COOKIE_SECURE).toBe(false);
    expect(() => parseEnv({ ...validDevEnv, COOKIE_SECURE: "maybe" })).toThrow(
      /Invalid environment configuration/,
    );
  });

  it("rejects short JWT secrets", () => {
    expect(() => parseEnv({ ...validDevEnv, JWT_ACCESS_SECRET: "too-short" })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
    expect(() => parseEnv({ ...validDevEnv, JWT_REFRESH_SECRET: "too-short" })).toThrow(
      /JWT_REFRESH_SECRET/,
    );
  });

  it("rejects wildcard, trailing-slash, path, or malformed CORS_ORIGIN values", () => {
    expect(() => parseEnv({ ...validDevEnv, CORS_ORIGIN: "*" })).toThrow(/CORS_ORIGIN/);
    expect(() => parseEnv({ ...validDevEnv, CORS_ORIGIN: "not-a-url" })).toThrow(/CORS_ORIGIN/);
    expect(() => parseEnv({ ...validDevEnv, CORS_ORIGIN: "http://localhost:5173/" })).toThrow(
      /CORS_ORIGIN/,
    );
    expect(() => parseEnv({ ...validDevEnv, CORS_ORIGIN: "http://localhost:5173/app" })).toThrow(
      /CORS_ORIGIN/,
    );
  });

  it("rejects zero or non-positive JWT TTL durations", () => {
    expect(() => parseEnv({ ...validDevEnv, JWT_ACCESS_TTL: "0s" })).toThrow(/JWT_ACCESS_TTL/);
    expect(() => parseEnv({ ...validDevEnv, JWT_REFRESH_TTL: "0m" })).toThrow(/JWT_REFRESH_TTL/);
    expect(() => parseEnv({ ...validDevEnv, JWT_ACCESS_TTL: "00h" })).toThrow(/JWT_ACCESS_TTL/);
  });

  it("rejects COOKIE_SAME_SITE=none without COOKIE_SECURE=true", () => {
    expect(() =>
      parseEnv({ ...validDevEnv, COOKIE_SAME_SITE: "none", COOKIE_SECURE: "false" }),
    ).toThrow(/COOKIE_SECURE/);
  });

  it("rejects CHANGE_ME_ placeholders in production for secrets and DATABASE_URL", () => {
    const prodWithPlaceholders = {
      ...validDevEnv,
      NODE_ENV: "production",
      COOKIE_SECURE: "true",
    };

    expect(() => parseEnv(prodWithPlaceholders)).toThrow(/DATABASE_URL.*CHANGE_ME_/);
    expect(() =>
      parseEnv({
        ...prodWithPlaceholders,
        DATABASE_URL: "postgresql://lumetir:prod-db-pass-value@postgres:5432/lumetir",
      }),
    ).toThrow(/JWT_ACCESS_SECRET.*CHANGE_ME_/);
  });

  it("accepts non-placeholder configuration in production", () => {
    const parsed = parseEnv({
      ...validDevEnv,
      NODE_ENV: "production",
      COOKIE_SECURE: "true",
      DATABASE_URL: "postgresql://lumetir:prod-db-pass-value@postgres:5432/lumetir",
      JWT_ACCESS_SECRET: "prod-access-secret-value-at-least-thirty-two-chars",
      JWT_REFRESH_SECRET: "prod-refresh-secret-value-at-least-thirty-two-chars",
    });

    expect(parsed.NODE_ENV).toBe("production");
    expect(parsed.COOKIE_SECURE).toBe(true);
  });
});
