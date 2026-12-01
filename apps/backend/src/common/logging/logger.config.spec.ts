import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import {
  createNestPinoParams,
  createPinoLoggerOptions,
  PINO_REDACT_CENSOR,
  PINO_REDACT_PATHS,
} from "./logger.config";

describe("logger.config", () => {
  it("declares redaction paths for auth headers, credentials, tokens, and window titles", () => {
    expect(PINO_REDACT_PATHS).toContain("req.headers.authorization");
    expect(PINO_REDACT_PATHS).toContain("req.headers.cookie");
    expect(PINO_REDACT_PATHS).toContain('req.headers["x-device-token"]');
    expect(PINO_REDACT_PATHS).toContain('req.headers["x-local-secret"]');
    expect(PINO_REDACT_PATHS).toContain('res.headers["set-cookie"]');
    expect(PINO_REDACT_PATHS).toContain("*.password");
    expect(PINO_REDACT_PATHS).toContain("*.api_token");
    expect(PINO_REDACT_PATHS).toContain("*.window_title");
    expect(PINO_REDACT_PATHS).toContain("sessions[*].window_title");
    expect(PINO_REDACT_PATHS).toContain("*.sessions[*].window_title");
    expect(PINO_REDACT_PATHS).toContain("req.body.api_token");
  });

  it("redacts sensitive headers, tokens, passwords, and window titles in emitted Pino JSON logs", () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString("utf8"));
        callback();
      },
    });

    const logger = pino(
      createPinoLoggerOptions({ NODE_ENV: "production", LOG_LEVEL: "info" }),
      sink,
    );

    logger.info(
      {
        req: {
          headers: {
            authorization: "Bearer sensitive-access-value",
            cookie: "lumetir_refresh_token=sensitive-cookie-value",
            "x-device-token": "sensitive-device-value",
            "x-local-secret": "sensitive-local-value",
          },
        },
        res: {
          headers: {
            "set-cookie": "lumetir_refresh_token=rotated-value; HttpOnly",
          },
        },
        payload: {
          password: "sensitive-user-password",
          password_hash: "sensitive-argon2-hash",
          api_token: "sensitive-api-token",
          access_token: "sensitive-jwt",
          refresh_token: "sensitive-refresh",
          window_title: "Confidential HR Document - Editor",
          raw_identifier: "code.exe",
        },
        sessions: [
          {
            source_type: "desktop_app",
            raw_identifier: "code.exe",
            window_title: "Secret Salary Spreadsheet",
          },
        ],
      },
      "sync request processed",
    );

    expect(lines).toHaveLength(1);
    const serialized = lines[0];
    expect(serialized).not.toContain("sensitive-access-value");
    expect(serialized).not.toContain("sensitive-cookie-value");
    expect(serialized).not.toContain("sensitive-device-value");
    expect(serialized).not.toContain("sensitive-local-value");
    expect(serialized).not.toContain("rotated-value");
    expect(serialized).not.toContain("sensitive-user-password");
    expect(serialized).not.toContain("sensitive-argon2-hash");
    expect(serialized).not.toContain("sensitive-api-token");
    expect(serialized).not.toContain("Confidential HR Document");
    expect(serialized).not.toContain("Secret Salary Spreadsheet");

    const parsed = JSON.parse(serialized) as {
      req: { headers: Record<string, string> };
      res: { headers: Record<string, string> };
      payload: Record<string, string>;
      sessions: Array<Record<string, string>>;
    };

    expect(parsed.req.headers.authorization).toBe(PINO_REDACT_CENSOR);
    expect(parsed.req.headers.cookie).toBe(PINO_REDACT_CENSOR);
    expect(parsed.req.headers["x-device-token"]).toBe(PINO_REDACT_CENSOR);
    expect(parsed.req.headers["x-local-secret"]).toBe(PINO_REDACT_CENSOR);
    expect(parsed.res.headers["set-cookie"]).toBe(PINO_REDACT_CENSOR);
    expect(parsed.payload.password).toBe(PINO_REDACT_CENSOR);
    expect(parsed.payload.window_title).toBe(PINO_REDACT_CENSOR);
    expect(parsed.payload.raw_identifier).toBe("code.exe");
    expect(parsed.sessions[0].window_title).toBe(PINO_REDACT_CENSOR);
    expect(parsed.sessions[0].raw_identifier).toBe("code.exe");
  });

  it("silences logs in test mode and avoids pino-pretty transport in production", () => {
    const testParams = createNestPinoParams({ NODE_ENV: "test", LOG_LEVEL: "debug" });
    const prodParams = createNestPinoParams({ NODE_ENV: "production", LOG_LEVEL: "info" });

    expect(testParams.pinoHttp).toBeDefined();
    expect((testParams.pinoHttp as { level?: string }).level).toBe("silent");
    expect((testParams.pinoHttp as { autoLogging?: boolean }).autoLogging).toBe(false);
    expect((prodParams.pinoHttp as { transport?: unknown }).transport).toBeUndefined();
  });
});
