import { ServiceUnavailableException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { HealthController } from "./health.controller";

describe("HealthController", () => {
  it("returns status ok and database up when SELECT 1 succeeds", async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({ rows: [{ "?column?": 1 }] }),
    } as unknown as Pool;

    const controller = new HealthController(mockPool);
    const response = await controller.getHealth();

    expect(response.status).toBe("ok");
    expect(response.database).toBe("up");
    expect(Date.parse(response.timestamp)).not.toBeNaN();
    expect(mockPool.query).toHaveBeenCalledWith("SELECT 1");
  });

  it("throws 503 ServiceUnavailableException with degraded payload when database fails", async () => {
    const mockPool = {
      query: vi.fn().mockRejectedValue(new Error("connection refused")),
    } as unknown as Pool;

    const controller = new HealthController(mockPool);

    try {
      await controller.getHealth();
      expect.unreachable("Expected ServiceUnavailableException to be thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      const response = (error as ServiceUnavailableException).getResponse() as Record<
        string,
        unknown
      >;
      expect(response.status).toBe("degraded");
      expect(response.database).toBe("down");
      expect(typeof response.timestamp).toBe("string");
    }
  });
});
