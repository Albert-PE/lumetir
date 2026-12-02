import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const HEX_PATTERN = /^[0-9a-fA-F]+$/;

export interface MintedOpaqueToken {
  raw: string;
  sha256: string;
}

/**
 * Generates a cryptographically strong opaque token with the specified prefix.
 * Defaults to 32 random bytes (256 bits of entropy, 64 lowercase hex characters).
 */
export function generateOpaqueToken(prefix: string, byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 16) {
    throw new Error("Opaque token byteLength must be an integer >= 16");
  }

  return `${prefix}${randomBytes(byteLength).toString("hex")}`;
}

/**
 * Computes the lowercase hexadecimal SHA-256 digest of a UTF-8 string.
 */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Mints a high-entropy opaque bearer value alongside its SHA-256 hex digest.
 */
export function mintOpaqueToken(prefix: string, byteLength = 32): MintedOpaqueToken {
  const raw = generateOpaqueToken(prefix, byteLength);
  return {
    raw,
    sha256: sha256Hex(raw),
  };
}

/**
 * Performs constant-time equality comparison between two hexadecimal digests.
 * Safely returns false for invalid hex strings or mismatched byte lengths.
 */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (
    a.length === 0 ||
    b.length === 0 ||
    a.length % 2 !== 0 ||
    b.length % 2 !== 0 ||
    !HEX_PATTERN.test(a) ||
    !HEX_PATTERN.test(b)
  ) {
    return false;
  }

  const bufferA = Buffer.from(a, "hex");
  const bufferB = Buffer.from(b, "hex");

  if (bufferA.length !== bufferB.length) {
    return false;
  }

  return timingSafeEqual(bufferA, bufferB);
}
