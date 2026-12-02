import { describe, expect, it } from "vitest";
import {
  analyticsRhythmQuerySchema,
  analyticsSummaryQuerySchema,
  extractTargetFilter,
} from "./analytics.schemas";

const VALID_UUID_1 = "01950000-0000-7000-8000-000000000001";
const VALID_UUID_2 = "01950000-0000-7000-8000-000000000002";
const VALID_UUID_3 = "01950000-0000-7000-8000-000000000003";

describe("analytics query schemas", () => {
  describe("date validation and range limits", () => {
    it("accepts a valid single-day query with defaults", () => {
      const summary = analyticsSummaryQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
      });
      expect(summary).toEqual({
        from: "2026-03-10",
        to: "2026-03-10",
        uncategorized: false,
        limit: 200,
        offset: 0,
      });

      const rhythm = analyticsRhythmQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
      });
      expect(rhythm).toEqual({
        from: "2026-03-10",
        to: "2026-03-10",
        uncategorized: false,
        include_micro_sessions: false,
      });
    });

    it("accepts a leap day in a leap year and rejects invalid calendar dates", () => {
      expect(
        analyticsSummaryQuerySchema.safeParse({ from: "2024-02-29", to: "2024-02-29" }).success,
      ).toBe(true);

      const invalidDates = [
        "2026-02-30",
        "2026-02-29",
        "2026-04-31",
        "2026-13-01",
        "2026-00-10",
        "2026-3-10",
        "2026-03-10T00:00:00Z",
        "not-a-date",
      ];

      for (const badDate of invalidDates) {
        expect(
          analyticsSummaryQuerySchema.safeParse({ from: badDate, to: "2026-03-10" }).success,
        ).toBe(false);
        expect(
          analyticsRhythmQuerySchema.safeParse({ from: "2026-03-10", to: badDate }).success,
        ).toBe(false);
      }
    });

    it("rejects from > to", () => {
      const result = analyticsSummaryQuerySchema.safeParse({
        from: "2026-03-11",
        to: "2026-03-10",
      });
      expect(result.success).toBe(false);
    });

    it("accepts an exact 366 inclusive-day span and rejects 367 days", () => {
      // 2024 is a leap year: 2024-01-01 .. 2024-12-31 is 366 inclusive days
      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2024-01-01",
          to: "2024-12-31",
        }).success,
      ).toBe(true);

      // 367 inclusive days must fail
      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2024-01-01",
          to: "2025-01-01",
        }).success,
      ).toBe(false);

      expect(
        analyticsRhythmQuerySchema.safeParse({
          from: "2024-01-01",
          to: "2025-01-01",
        }).success,
      ).toBe(false);
    });
  });

  describe("XOR target filter validation", () => {
    it("allows each target mode individually alongside device_id", () => {
      const byGroup = analyticsSummaryQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
        device_id: VALID_UUID_1,
        group_id: VALID_UUID_2,
      });
      expect(extractTargetFilter(byGroup)).toEqual({ kind: "group", groupId: VALID_UUID_2 });

      const byUncategorized = analyticsSummaryQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
        uncategorized: "true",
      });
      expect(extractTargetFilter(byUncategorized)).toEqual({ kind: "uncategorized" });

      const byCanonical = analyticsSummaryQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
        canonical_app_id: VALID_UUID_3,
      });
      expect(extractTargetFilter(byCanonical)).toEqual({
        kind: "canonical_app",
        canonicalAppId: VALID_UUID_3,
      });

      const byRaw = analyticsSummaryQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
        source_type: "desktop_app",
        raw_identifier: "  Code.exe  ",
      });
      expect(extractTargetFilter(byRaw)).toEqual({
        kind: "raw_identifier",
        sourceType: "desktop_app",
        rawIdentifier: "code.exe",
      });
    });

    it("treats uncategorized='false' as inactive so another target filter is allowed", () => {
      const parsed = analyticsSummaryQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
        uncategorized: "false",
        group_id: VALID_UUID_1,
      });
      expect(parsed.uncategorized).toBe(false);
      expect(extractTargetFilter(parsed)).toEqual({ kind: "group", groupId: VALID_UUID_1 });
    });

    it("rejects partial source_type / raw_identifier pairs", () => {
      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          source_type: "web_domain",
        }).success,
      ).toBe(false);

      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          raw_identifier: "youtube.com",
        }).success,
      ).toBe(false);

      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          source_type: "web_domain",
          raw_identifier: "   ",
        }).success,
      ).toBe(false);
    });

    it("rejects combining multiple active target filters", () => {
      const conflictingPayloads = [
        { group_id: VALID_UUID_1, uncategorized: "true" },
        { group_id: VALID_UUID_1, canonical_app_id: VALID_UUID_2 },
        {
          group_id: VALID_UUID_1,
          source_type: "web_domain",
          raw_identifier: "youtube.com",
        },
        { uncategorized: "true", canonical_app_id: VALID_UUID_2 },
        {
          uncategorized: "true",
          source_type: "desktop_app",
          raw_identifier: "custom.exe",
        },
        {
          canonical_app_id: VALID_UUID_2,
          source_type: "desktop_app",
          raw_identifier: "code.exe",
        },
      ];

      for (const conflict of conflictingPayloads) {
        expect(
          analyticsSummaryQuerySchema.safeParse({
            from: "2026-03-10",
            to: "2026-03-10",
            ...conflict,
          }).success,
        ).toBe(false);
        expect(
          analyticsRhythmQuerySchema.safeParse({
            from: "2026-03-10",
            to: "2026-03-10",
            ...conflict,
          }).success,
        ).toBe(false);
      }
    });
  });

  describe("strict string-boolean parsing", () => {
    it("parses 'false' strictly as false and 'true' as true, rejecting invalid values", () => {
      const rhythmFalse = analyticsRhythmQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
        uncategorized: "false",
        include_micro_sessions: "false",
      });
      expect(rhythmFalse.uncategorized).toBe(false);
      expect(rhythmFalse.include_micro_sessions).toBe(false);

      const rhythmTrue = analyticsRhythmQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
        include_micro_sessions: "true",
      });
      expect(rhythmTrue.include_micro_sessions).toBe(true);

      const badBooleans = ["0", "1", "yes", "no", "TRUE", "FALSE", "", true, false];
      for (const badValue of badBooleans) {
        expect(
          analyticsRhythmQuerySchema.safeParse({
            from: "2026-03-10",
            to: "2026-03-10",
            include_micro_sessions: badValue,
          }).success,
        ).toBe(false);

        expect(
          analyticsSummaryQuerySchema.safeParse({
            from: "2026-03-10",
            to: "2026-03-10",
            uncategorized: badValue,
          }).success,
        ).toBe(false);
      }
    });
  });

  describe("summary pagination, search, and strict unknown-key rejection", () => {
    it("parses valid limit, offset, and normalizes empty/whitespace search to undefined", () => {
      const parsed = analyticsSummaryQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
        limit: "25",
        offset: "50",
        search: "  YouTube  ",
      });
      expect(parsed.limit).toBe(25);
      expect(parsed.offset).toBe(50);
      expect(parsed.search).toBe("YouTube");

      const emptySearch = analyticsSummaryQuerySchema.parse({
        from: "2026-03-10",
        to: "2026-03-10",
        search: "   ",
      });
      expect(emptySearch.search).toBeUndefined();
    });

    it("rejects out-of-range or non-integer limit/offset and overlong search", () => {
      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          limit: "0",
        }).success,
      ).toBe(false);

      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          limit: "201",
        }).success,
      ).toBe(false);

      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          limit: "10.5",
        }).success,
      ).toBe(false);

      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          offset: "-1",
        }).success,
      ).toBe(false);

      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          search: "x".repeat(201),
        }).success,
      ).toBe(false);
    });

    it("rejects unknown query parameters via .strict()", () => {
      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          include_micro_sessions: "true",
        }).success,
      ).toBe(false);

      expect(
        analyticsRhythmQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          limit: "10",
        }).success,
      ).toBe(false);

      expect(
        analyticsSummaryQuerySchema.safeParse({
          from: "2026-03-10",
          to: "2026-03-10",
          extra_field: "malicious",
        }).success,
      ).toBe(false);
    });
  });
});
