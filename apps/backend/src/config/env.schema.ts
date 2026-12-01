import { z } from "zod";

const PLACEHOLDER_MARKER = "CHANGE_ME_";

const booleanEnvSchema = z.preprocess((value) => {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") {
      return true;
    }
    if (normalized === "false" || normalized === "0") {
      return false;
    }
  }
  return value;
}, z.boolean());

const durationTtlSchema = z
  .string()
  .trim()
  .regex(
    /^[1-9]\d*[smhd]$/,
    "Duration must use a positive integer with unit s, m, h, or d (e.g., 15m)",
  );

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_HOST: z.string().trim().min(1).default("127.0.0.1"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    DATABASE_URL: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) => value.startsWith("postgresql://") || value.startsWith("postgres://"),
        "DATABASE_URL must be a PostgreSQL connection URI",
      ),
    JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
    JWT_ACCESS_TTL: durationTtlSchema.default("15m"),
    JWT_REFRESH_SECRET: z.string().min(32, "JWT_REFRESH_SECRET must be at least 32 characters"),
    JWT_REFRESH_TTL: durationTtlSchema.default("30d"),
    CORS_ORIGIN: z.string().trim().min(1).default("http://localhost:5173"),
    COOKIE_SECURE: booleanEnvSchema.default(false),
    COOKIE_SAME_SITE: z.enum(["strict", "lax", "none"]).default("lax"),
    THROTTLE_TTL_MS: z.coerce.number().int().min(1000).default(60000),
    THROTTLE_LIMIT: z.coerce.number().int().min(1).default(120),
  })
  .superRefine((env, ctx) => {
    const origins = env.CORS_ORIGIN.split(",")
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0);

    if (origins.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CORS_ORIGIN"],
        message: "CORS_ORIGIN must include at least one valid origin",
      });
    }

    for (const origin of origins) {
      if (origin === "*") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CORS_ORIGIN"],
          message: "Wildcard '*' is not permitted in CORS_ORIGIN when credentials are enabled",
        });
        continue;
      }

      try {
        const parsed = new URL(origin);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["CORS_ORIGIN"],
            message: `CORS_ORIGIN entry "${origin}" must use http or https`,
          });
        } else if (parsed.origin !== origin) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["CORS_ORIGIN"],
            message: `CORS_ORIGIN entry "${origin}" must be a bare origin without trailing slash, path, query, or fragment`,
          });
        }
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CORS_ORIGIN"],
          message: `CORS_ORIGIN entry "${origin}" is not a valid URL`,
        });
      }
    }

    if (env.COOKIE_SAME_SITE === "none" && !env.COOKIE_SECURE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["COOKIE_SECURE"],
        message: "COOKIE_SECURE must be true when COOKIE_SAME_SITE is 'none'",
      });
    }

    if (env.NODE_ENV === "production") {
      const guardedKeys = ["DATABASE_URL", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET"] as const;
      for (const key of guardedKeys) {
        if (env[key].includes(PLACEHOLDER_MARKER)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} must not contain placeholder value "${PLACEHOLDER_MARKER}" in production`,
          });
        }
      }
    }
  });

export type AppEnv = z.infer<typeof envSchema> & {
  CORS_ORIGINS: string[];
};

export function parseEnv(rawEnv: Record<string, unknown>): AppEnv {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const parsed = result.data;
  const corsOrigins = parsed.CORS_ORIGIN.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  return {
    ...parsed,
    CORS_ORIGINS: corsOrigins,
  };
}
