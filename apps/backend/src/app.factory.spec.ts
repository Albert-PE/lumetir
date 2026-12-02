import { IncomingMessage, type OutgoingHttpHeaders, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  type INestApplication,
  Post,
} from "@nestjs/common";
import { SwaggerModule } from "@nestjs/swagger";
import { Test } from "@nestjs/testing";
import type { Express } from "express";
import { LoggerModule } from "nestjs-pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configureApp, JSON_BODY_LIMIT } from "./app.factory";
import { createNestPinoParams } from "./common/logging/logger.config";
import { parseEnv } from "./config/env.schema";

@Controller("echo")
class EchoTestController {
  @Post()
  @HttpCode(HttpStatus.OK)
  echo(@Body() body: Record<string, unknown>): Record<string, unknown> {
    return body;
  }
}

/**
 * Dispatches a synthetic HTTP/1.1 request directly through Express without
 * opening TCP loopback sockets so the real NestJS + body-parser + zlib
 * inflation pipeline can be verified deterministically inside sandboxed
 * Windows environments and CI alike.
 */
async function dispatchInMemoryRequest(
  expressApp: Express,
  options: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: Buffer;
  },
): Promise<{ statusCode: number; headers: OutgoingHttpHeaders; bodyText: string }> {
  const reqStream = Readable.from([options.body]);
  const req = Object.assign(reqStream, {
    method: options.method,
    url: options.url,
    httpVersion: "1.1",
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    headers: {
      ...options.headers,
      "content-length": String(options.body.length),
    },
    socket: { remoteAddress: "127.0.0.1" },
    connection: { remoteAddress: "127.0.0.1" },
  }) as unknown as IncomingMessage;
  Object.setPrototypeOf(req, IncomingMessage.prototype);

  const res = new ServerResponse(req);
  const bodyChunks: Buffer[] = [];
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  return new Promise<{ statusCode: number; headers: OutgoingHttpHeaders; bodyText: string }>(
    (resolve) => {
      res.write = ((
        chunk: Buffer | string,
        encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
        cb?: (error: Error | null | undefined) => void,
      ) => {
        if (chunk) {
          bodyChunks.push(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(chunk, typeof encodingOrCb === "string" ? encodingOrCb : "utf8"),
          );
        }
        if (typeof encodingOrCb === "function") {
          return origWrite(chunk, encodingOrCb);
        }
        return origWrite(chunk, encodingOrCb ?? "utf8", cb);
      }) as typeof res.write;

      res.end = ((
        chunk?: Buffer | string | (() => void),
        encodingOrCb?: BufferEncoding | (() => void),
        cb?: () => void,
      ) => {
        if (chunk && typeof chunk !== "function") {
          bodyChunks.push(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(chunk, typeof encodingOrCb === "string" ? encodingOrCb : "utf8"),
          );
        }
        let ret: ServerResponse;
        if (typeof chunk === "function") {
          ret = origEnd(chunk);
        } else if (typeof encodingOrCb === "function") {
          ret = origEnd(chunk, encodingOrCb);
        } else {
          ret = origEnd(chunk, encodingOrCb ?? "utf8", cb);
        }
        resolve({
          statusCode: res.statusCode,
          headers: res.getHeaders(),
          bodyText: Buffer.concat(bodyChunks).toString("utf8"),
        });
        return ret;
      }) as typeof res.end;

      expressApp(req, res);
    },
  );
}

function createMockApp(): INestApplication & { useBodyParser: ReturnType<typeof vi.fn> } {
  return {
    get: vi.fn().mockReturnValue(undefined),
    useLogger: vi.fn(),
    use: vi.fn(),
    useBodyParser: vi.fn(),
    enableCors: vi.fn(),
    setGlobalPrefix: vi.fn(),
    enableShutdownHooks: vi.fn(),
  } as unknown as INestApplication & { useBodyParser: ReturnType<typeof vi.fn> };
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

    expect(app.useBodyParser).toHaveBeenCalledWith("json", {
      limit: JSON_BODY_LIMIT,
      inflate: true,
    });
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

    expect(app.useBodyParser).toHaveBeenCalledWith("json", {
      limit: JSON_BODY_LIMIT,
      inflate: true,
    });
    expect(app.setGlobalPrefix).toHaveBeenCalledWith("api/v1");
    expect(app.enableShutdownHooks).toHaveBeenCalledTimes(1);
    expect(createDocSpy).not.toHaveBeenCalled();
    expect(setupSpy).not.toHaveBeenCalled();
  });

  it("inflates real gzip-compressed JSON and enforces the 1mb JSON body limit in NestJS", async () => {
    const env = parseEnv({ ...baseEnv, NODE_ENV: "test" });
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot(createNestPinoParams(env))],
      controllers: [EchoTestController],
    }).compile();

    const app = moduleRef.createNestApplication();
    configureApp(app, env);
    await app.init();

    const expressApp = app.getHttpAdapter().getInstance() as Express;

    try {
      // Confirm only our single configured jsonParser is mounted (superseding default 100kb parser)
      const jsonParsers = expressApp.router.stack.filter(
        (layer) => layer.handle.name === "jsonParser",
      );
      expect(jsonParsers).toHaveLength(1);

      // 1. Gzip-compressed JSON inflates cleanly into req.body
      const originalPayload = { config_version: 0, note: "gzipped-sync-payload", count: 42 };
      const gzipped = gzipSync(Buffer.from(JSON.stringify(originalPayload), "utf8"));

      const gzipRes = await dispatchInMemoryRequest(expressApp, {
        method: "POST",
        url: "/api/v1/echo",
        headers: {
          "content-type": "application/json",
          "content-encoding": "gzip",
        },
        body: gzipped,
      });

      expect(gzipRes.statusCode).toBe(200);
      expect(JSON.parse(gzipRes.bodyText)).toEqual(originalPayload);

      // 2. Payload > 100kb (default Express limit) and < 1mb succeeds
      const mediumBody = Buffer.from(JSON.stringify({ data: "a".repeat(200 * 1024) }), "utf8");
      const mediumRes = await dispatchInMemoryRequest(expressApp, {
        method: "POST",
        url: "/api/v1/echo",
        headers: { "content-type": "application/json" },
        body: mediumBody,
      });

      expect(mediumRes.statusCode).toBe(200);
      expect((JSON.parse(mediumRes.bodyText) as { data: string }).data.length).toBe(200 * 1024);

      // 3. Payload > 1mb is rejected with 413 Payload Too Large WITH Helmet and CORS headers
      const oversizedBody = Buffer.from(JSON.stringify({ data: "b".repeat(1_150_000) }), "utf8");
      const oversizedRes = await dispatchInMemoryRequest(expressApp, {
        method: "POST",
        url: "/api/v1/echo",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:5173",
        },
        body: oversizedBody,
      });

      expect(oversizedRes.statusCode).toBe(413);
      expect(oversizedRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(oversizedRes.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    } finally {
      await app.close();
    }
  });
});
