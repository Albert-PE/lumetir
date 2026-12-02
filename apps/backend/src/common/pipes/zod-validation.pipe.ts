import { BadRequestException, type PipeTransform } from "@nestjs/common";
import type { z } from "zod";

/**
 * Validates incoming NestJS body, query, or path parameters using a Zod schema.
 * Rejects unknown fields when paired with `.strict()` object schemas and emits
 * an HTTP 400 response matching the OpenAPI `ErrorResponse` contract.
 */
export class ZodValidationPipe<TSchema extends z.ZodType> implements PipeTransform<
  unknown,
  z.output<TSchema>
> {
  constructor(private readonly schema: TSchema) {}

  transform(value: unknown): z.output<TSchema> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      const messages = result.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join(".") : "payload";
        return `${path}: ${issue.message}`;
      });

      throw new BadRequestException({
        statusCode: 400,
        message: messages,
        error: "Bad Request",
      });
    }

    return result.data;
  }
}
