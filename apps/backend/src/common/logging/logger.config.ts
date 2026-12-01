import type { Params } from "nestjs-pino";
import type { LoggerOptions } from "pino";
import type { AppEnv } from "../../config/env.schema";

export const PINO_REDACT_CENSOR = "[REDACTED]";

export const PINO_REDACT_PATHS: readonly string[] = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-device-token"]',
  'req.headers["x-local-secret"]',
  'res.headers["set-cookie"]',
  "*.password",
  "*.passwordHash",
  "*.password_hash",
  "*.token",
  "*.accessToken",
  "*.access_token",
  "*.refreshToken",
  "*.refresh_token",
  "*.apiToken",
  "*.api_token",
  "*.windowTitle",
  "*.window_title",
  "password",
  "passwordHash",
  "password_hash",
  "token",
  "accessToken",
  "access_token",
  "refreshToken",
  "refresh_token",
  "apiToken",
  "api_token",
  "windowTitle",
  "window_title",
  "sessions[*].window_title",
  "sessions[*].windowTitle",
  "*.sessions[*].window_title",
  "*.sessions[*].windowTitle",
  "req.body.password",
  "req.body.token",
  "req.body.access_token",
  "req.body.refresh_token",
  "req.body.api_token",
  "req.body.window_title",
  "req.body.windowTitle",
  "req.body.sessions[*].window_title",
  "req.body.sessions[*].windowTitle",
];

export function createPinoLoggerOptions(
  env: Pick<AppEnv, "NODE_ENV" | "LOG_LEVEL">,
): LoggerOptions {
  return {
    level: env.NODE_ENV === "test" ? "silent" : env.LOG_LEVEL,
    redact: {
      paths: [...PINO_REDACT_PATHS],
      censor: PINO_REDACT_CENSOR,
    },
  };
}

export function createNestPinoParams(env: Pick<AppEnv, "NODE_ENV" | "LOG_LEVEL">): Params {
  const baseOptions = createPinoLoggerOptions(env);
  const usePrettyTransport = env.NODE_ENV === "development";

  return {
    pinoHttp: {
      ...baseOptions,
      autoLogging: env.NODE_ENV !== "test",
      transport: usePrettyTransport
        ? {
            target: "pino-pretty",
            options: {
              colorize: true,
              singleLine: true,
            },
          }
        : undefined,
    },
  };
}
