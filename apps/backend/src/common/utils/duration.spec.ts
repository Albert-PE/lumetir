import { describe, expect, it } from "vitest";
import { parseDurationToMs, parseDurationToSeconds } from "./duration";

describe("duration parsing utilities", () => {
  it("parses valid duration strings into exact seconds and milliseconds", () => {
    expect(parseDurationToSeconds("15m")).toBe(900);
    expect(parseDurationToSeconds("30d")).toBe(2_592_000);
    expect(parseDurationToSeconds("3600s")).toBe(3600);
    expect(parseDurationToSeconds("1h")).toBe(3600);
    expect(parseDurationToSeconds("  2h  ")).toBe(7200);

    expect(parseDurationToMs("15m")).toBe(900_000);
    expect(parseDurationToMs("30d")).toBe(2_592_000_000);
  });

  it("rejects zero, negative, empty, decimal, or unsupported unit durations", () => {
    const invalidInputs = ["", "0s", "-5m", "15x", "1.5h", "abc", "m", "10ms"];
    for (const value of invalidInputs) {
      expect(() => parseDurationToSeconds(value)).toThrow();
      expect(() => parseDurationToMs(value)).toThrow();
    }
  });
});
