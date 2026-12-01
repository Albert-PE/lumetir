import { v7 as uuidv7 } from "uuid";

/**
 * Generates a time-ordered RFC 9562 UUIDv7 for B-tree friendly primary keys.
 */
export function generateUuidV7(): string {
  return uuidv7();
}
