const DURATION_PATTERN = /^([1-9]\d*)([smhd])$/;

const UNIT_TO_SECONDS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86_400,
};

/**
 * Parses a positive duration string (e.g., "15m", "30d", "3600s", "1h")
 * into its exact value in seconds.
 */
export function parseDurationToSeconds(duration: string): number {
  const trimmed = duration.trim();
  const match = DURATION_PATTERN.exec(trimmed);
  if (!match) {
    throw new Error(
      `Invalid duration "${duration}": expected a positive integer followed by s, m, h, or d`,
    );
  }

  const amount = Number.parseInt(match[1], 10);
  const unit = match[2];
  const multiplier = UNIT_TO_SECONDS[unit];

  if (!Number.isSafeInteger(amount) || multiplier === undefined) {
    throw new Error(`Invalid duration "${duration}"`);
  }

  const totalSeconds = amount * multiplier;
  if (!Number.isSafeInteger(totalSeconds)) {
    throw new Error(`Duration "${duration}" overflows safe integer bounds`);
  }

  return totalSeconds;
}

/**
 * Parses a positive duration string into its exact value in milliseconds.
 */
export function parseDurationToMs(duration: string): number {
  const ms = parseDurationToSeconds(duration) * 1000;
  if (!Number.isSafeInteger(ms)) {
    throw new Error(`Duration "${duration}" in milliseconds overflows safe integer bounds`);
  }

  return ms;
}
