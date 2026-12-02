import { describe, expect, it } from "vitest";
import { PasswordService } from "./password.service";

describe("PasswordService (Argon2id)", () => {
  const service = new PasswordService();

  it("hashes with Argon2id OWASP parameters, unique salts, and verifies matching passwords", async () => {
    const plainPassword = "correct-horse-battery-staple";
    const hashA = await service.hashPassword(plainPassword);
    const hashB = await service.hashPassword(plainPassword);

    expect(hashA).not.toBe(hashB);
    expect(hashA.startsWith("$argon2id$v=19$m=19456,t=2,p=1$")).toBe(true);

    await expect(service.verifyPassword(hashA, plainPassword)).resolves.toBe(true);
    await expect(service.verifyPassword(hashB, plainPassword)).resolves.toBe(true);
    await expect(service.verifyPassword(hashA, "wrong-horse-battery-staple")).resolves.toBe(false);
  });

  it("returns false safely when verifying against malformed hash strings", async () => {
    await expect(service.verifyPassword("not-a-valid-phc-hash", "some-password")).resolves.toBe(
      false,
    );
    await expect(service.verifyPassword("$argon2id$corrupted", "some-password")).resolves.toBe(
      false,
    );
  });

  it("executes dummy Argon2id verification without throwing", async () => {
    await service.onModuleInit();
    await expect(service.verifyDummyPassword("non-existent-user-attempt")).resolves.toBeUndefined();
  });
});
