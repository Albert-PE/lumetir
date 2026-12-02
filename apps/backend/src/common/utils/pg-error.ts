export const PG_UNIQUE_VIOLATION = "23505";

/**
 * Extracts a PostgreSQL SQLSTATE error code from either a direct `pg` error
 * or a Drizzle-wrapped error whose `cause` contains the underlying `pg` error.
 */
export function extractPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }

  const record = error as { code?: unknown; cause?: unknown };
  if (typeof record.code === "string") {
    return record.code;
  }

  if (record.cause && typeof record.cause === "object") {
    const cause = record.cause as { code?: unknown };
    if (typeof cause.code === "string") {
      return cause.code;
    }
  }

  return undefined;
}
