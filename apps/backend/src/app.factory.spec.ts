import type { INestApplication } from "@nestjs/common";
import { SwaggerModule } from "@nestjs/swagger";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configureApp } from "./app.factory";
import { parseEnv } from "./config/env.schema";

function createMockApp(): INestApplication {
  return {
    get: vi.fn().mockReturnValue(undefined),
    useLogger: vi.fn(),
    use: vi.fn(),
    enableCors: vi.fn(),
    setGlobalPrefix: vi.fn(),
    enableShutdownHooks: vi.fn(),
  } as unknown as INestApplication;
}

const baseEnv = {
  API_HOST: "127.0.0.1",
  API_PORT: "3000",
  LOG_LEVEL: "info",
  DATABASE_URL: "postgresql://lumetir:local-test-password@127.0.0.1:5432/lumetir",
  JWT_ACCESS_SECRET: "app-factory-unit-test-access-secret-value-0001",
  JWT_ACCESS_TTL: "15m",
  JWT_REFRESH_SECRET: "app-factory-unit-test-refresh-secret-value-0001",
  JWT_REFRESH_TTL: "30d",
  CORS_ORIGIN: "http://localhost:5173",
  COOKIE_SECURE: "true",
  COOKIE_SAME_SITE: "lax",
  THROTTLE_TTL_MS: "60000",
  THROTTLE_LIMIT: "120",
};

describe("configureApp", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("mounts Swagger at /api/docs in development mode", () => {
    const createDocSpy = vi.spyOn(SwaggerModule, "createDocument").mockReturnValue({
      openapi: "3.0.0",
      info: { title: "Lumetir API", version: "0.1.0" },
      paths: {},
    });
    const setupSpy = vi.spyOn(SwaggerModule, "setup").mockImplementation(() => undefined);

    const app = createMockApp();
    const env = parseEnv({ ...baseEnv, NODE_ENV: "development" });

    configureApp(app, env);

    expect(app.setGlobalPrefix).toHaveBeenCalledWith("api/v1");
    expect(app.enableShutdownHooks).toHaveBeenCalledTimes(1);
    expect(app.enableCors).toHaveBeenCalledWith({
      origin: ["http://localhost:5173"],
      credentials: true,
    });
    expect(createDocSpy).toHaveBeenCalledTimes(1);
    expect(setupSpy).toHaveBeenCalledWith("api/docs", app, expect.any(Object));
  });

  it("skips mounting Swagger in production mode", () => {
    const createDocSpy = vi.spyOn(SwaggerModule, "createDocument");
    const setupSpy = vi.spyOn(SwaggerModule, "setup");

    const app = createMockApp();
    const env = parseEnv({ ...baseEnv, NODE_ENV: "production" });

    configureApp(app, env);

    expect(app.setGlobalPrefix).toHaveBeenCalledWith("api/v1");
    expect(app.enableShutdownHooks).toHaveBeenCalledTimes(1);
    expect(createDocSpy).not.toHaveBeenCalled();
    expect(setupSpy).not.toHaveBeenCalled();
  });
});
