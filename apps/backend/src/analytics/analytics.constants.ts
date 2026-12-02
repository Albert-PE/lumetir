export const MAX_ANALYTICS_RANGE_DAYS = 366;
export const DEFAULT_SUMMARY_ITEMS_LIMIT = 200;
export const MAX_SUMMARY_ITEMS_LIMIT = 200;
export const PG_INT4_MAX = 2_147_483_647;

export const UNCATEGORIZED_GROUP_NAME = "Uncategorized";
export const UNCATEGORIZED_GROUP_COLOR = "#6B7280";

export const MICRO_SESSION_THRESHOLD_MS = 15_000;
export const TIMELINE_CHUNK_COALESCE_GAP_MS = 5_000;
export const TIMELINE_MICRO_RECOALESCE_GAP_MS = 15_000;

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

/**
 * Parses a strict YYYY-MM-DD calendar date into its UTC midnight timestamp (ms).
 * Returns null if the string format is invalid or the calendar date does not exist
 * (for example, 2026-02-30 or 2026-02-29).
 */
export function parseStrictCalendarDateMs(value: string): number | null {
  const match = CALENDAR_DATE_PATTERN.exec(value);
  if (!match) {
    return null;
  }

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const utcMs = Date.UTC(year, month - 1, day);
  const date = new Date(utcMs);

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return utcMs;
}

/**
 * Formats a UTC midnight timestamp (ms) back to YYYY-MM-DD.
 */
export function formatUtcDate(utcMs: number): string {
  const date = new Date(utcMs);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Shifts a validated YYYY-MM-DD calendar date by `deltaDays` (positive or negative).
 */
export function shiftCalendarDate(dateStr: string, deltaDays: number): string {
  const utcMs = parseStrictCalendarDateMs(dateStr);
  if (utcMs === null) {
    throw new Error(`Invalid calendar date "${dateStr}"`);
  }
  return formatUtcDate(utcMs + deltaDays * MS_PER_DAY);
}

/**
 * Computes the inclusive day count between two validated YYYY-MM-DD dates.
 */
export function inclusiveCalendarDaySpan(from: string, to: string): number {
  const fromMs = parseStrictCalendarDateMs(from);
  const toMs = parseStrictCalendarDateMs(to);
  if (fromMs === null || toMs === null) {
    throw new Error(`Invalid calendar date range "${from}".."${to}"`);
  }
  return Math.round((toMs - fromMs) / MS_PER_DAY) + 1;
}
