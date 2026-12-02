import { randomBytes } from "node:crypto";
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { argon2id, argon2Verify } from "hash-wasm";

const ARGON2ID_SALT_BYTES = 16;

export const ARGON2ID_PARAMS = {
  parallelism: 1,
  iterations: 2,
  memorySize: 19_456, // 19 MiB (OWASP minimum baseline)
  hashLength: 32,
  outputType: "encoded",
} as const;

@Injectable()
export class PasswordService implements OnModuleInit {
  private dummyHashPromise: Promise<string> | null = null;

  async onModuleInit(): Promise<void> {
    await this.getDummyHash();
  }

  async hashPassword(plainPassword: string): Promise<string> {
    const salt = new Uint8Array(randomBytes(ARGON2ID_SALT_BYTES));
    return argon2id({
      password: plainPassword,
      salt,
      ...ARGON2ID_PARAMS,
    });
  }

  async verifyPassword(passwordHash: string, plainPassword: string): Promise<boolean> {
    if (!passwordHash.startsWith("$argon2id$")) {
      return false;
    }

    try {
      return await argon2Verify({
        password: plainPassword,
        hash: passwordHash,
      });
    } catch {
      return false;
    }
  }

  /**
   * Executes a real Argon2id verification against an ephemeral dummy hash when an
   * unknown email attempts to log in, equalizing response latency to resist
   * timing-based account enumeration.
   */
  async verifyDummyPassword(plainPassword: string): Promise<void> {
    const dummyHash = await this.getDummyHash();
    await this.verifyPassword(dummyHash, plainPassword);
  }

  private getDummyHash(): Promise<string> {
    if (!this.dummyHashPromise) {
      const dummySecret = randomBytes(32).toString("hex");
      this.dummyHashPromise = this.hashPassword(dummySecret);
    }
    return this.dummyHashPromise;
  }
}
