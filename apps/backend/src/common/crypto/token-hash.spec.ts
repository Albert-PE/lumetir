import { describe, expect, it } from "vitest";
import { generateOpaqueToken, mintOpaqueToken, sha256Hex, timingSafeEqualHex } from "./token-hash";

describe("token-hash crypto primitives", () => {
  it("generates high-entropy opaque tokens with the requested prefix", () => {
    const tokenA = generateOpaqueToken("lmt_dev_");
    const tokenB = generateOpaqueToken("lmt_dev_");

    expect(tokenA).toMatch(/^lmt_dev_[0-9a-f]{64}$/);
    expect(tokenB).toMatch(/^lmt_dev_[0-9a-f]{64}$/);
    expect(tokenA).not.toBe(tokenB);

    const shortToken = generateOpaqueToken("lmt_rt_", 16);
    expect(shortToken).toMatch(/^lmt_rt_[0-9a-f]{32}$/);
  });

  it("rejects insecurely small or non-integer byteLength values", () => {
    expect(() => generateOpaqueToken("lmt_", 8)).toThrow();
    expect(() => generateOpaqueToken("lmt_", 15)).toThrow();
    expect(() => generateOpaqueToken("lmt_", 24.5)).toThrow();
  });

  it("produces deterministic lowercase 64-character SHA-256 hex digests", () => {
    const digestA = sha256Hex("lumetir-sample-value");
    const digestB = sha256Hex("lumetir-sample-value");
    const digestOther = sha256Hex("lumetir-other-value");

    expect(digestA).toMatch(/^[0-9a-f]{64}$/);
    expect(digestA).toBe(digestB);
    expect(digestA).not.toBe(digestOther);
  });

  it("performs constant-time hex comparison safely across matches, mismatches, and malformed inputs", () => {
    const hashA = sha256Hex("device-token-alpha");
    const hashB = sha256Hex("device-token-beta");

    expect(timingSafeEqualHex(hashA, hashA)).toBe(true);
    expect(timingSafeEqualHex(hashA, hashA.toUpperCase())).toBe(true);
    expect(timingSafeEqualHex(hashA, hashB)).toBe(false);
    expect(timingSafeEqualHex(hashA, hashA.slice(0, 32))).toBe(false);
    expect(timingSafeEqualHex("", "")).toBe(false);
    expect(timingSafeEqualHex("abc", "abc")).toBe(false);
    expect(timingSafeEqualHex("zzzz", "zzzz")).toBe(false);
  });

  it("mints a high-entropy opaque token paired with its exact SHA-256 hex digest", () => {
    const mintedA = mintOpaqueToken("lmt_dev_");
    const mintedB = mintOpaqueToken("lmt_dev_");

    expect(mintedA.raw).toMatch(/^lmt_dev_[0-9a-f]{64}$/);
    expect(mintedA.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(mintedA.sha256).toBe(sha256Hex(mintedA.raw));
    expect(mintedA.raw).not.toBe(mintedB.raw);
    expect(mintedA.sha256).not.toBe(mintedB.sha256);

    const shortMinted = mintOpaqueToken("lmt_rt_", 16);
    expect(shortMinted.raw).toMatch(/^lmt_rt_[0-9a-f]{32}$/);
    expect(shortMinted.sha256).toBe(sha256Hex(shortMinted.raw));
  });
});
