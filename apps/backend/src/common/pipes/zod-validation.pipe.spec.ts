import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ZodValidationPipe } from "./zod-validation.pipe";

describe("ZodValidationPipe", () => {
  const sampleSchema = z
    .object({
      name: z.string().trim().min(1),
      nested: z
        .object({
          count: z.number().int().min(1),
        })
        .strict()
        .optional(),
    })
    .strict();

  const pipe = new ZodValidationPipe(sampleSchema);

  it("returns validated and transformed values on valid payloads", () => {
    const result = pipe.transform({ name: "  Workstation  ", nested: { count: 3 } });
    expect(result).toEqual({ name: "Workstation", nested: { count: 3 } });
  });

  it("rejects unknown fields on strict schemas with an OpenAPI ErrorResponse payload", () => {
    let caught: unknown;
    try {
      pipe.transform({ name: "Workstation", role: "admin" });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BadRequestException);
    const body = (caught as BadRequestException).getResponse() as {
      statusCode: number;
      message: string[];
      error: string;
    };
    expect(body.statusCode).toBe(400);
    expect(body.error).toBe("Bad Request");
    expect(Array.isArray(body.message)).toBe(true);
    expect(body.message.length).toBeGreaterThan(0);
  });

  it("includes nested field paths in validation error messages", () => {
    let caught: unknown;
    try {
      pipe.transform({ name: "Workstation", nested: { count: 0 } });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BadRequestException);
    const body = (caught as BadRequestException).getResponse() as {
      statusCode: number;
      message: string[];
    };
    expect(body.message.some((msg) => msg.includes("nested.count"))).toBe(true);
  });
});
