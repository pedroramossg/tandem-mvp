import argon2 from "argon2";
import crypto from "node:crypto";

const ARGON2_OPTIONS: argon2.Options & { raw?: false } = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

let cachedDummyHash: string | null = null;

async function getDummyHash(): Promise<string> {
  if (cachedDummyHash) {
    return cachedDummyHash;
  }
  cachedDummyHash = await hashPassword(crypto.randomBytes(24).toString("hex"));
  return cachedDummyHash;
}

/**
 * Hashes a plaintext password using Argon2id with OWASP-recommended parameters.
 */
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

/**
 * Verifies a plaintext password against an Argon2 hash, returning `false` on mismatch or malformed hash.
 */
export async function verifyPassword(
  hash: string,
  password: string
): Promise<boolean> {
  if (!hash || !password) {
    return false;
  }
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/**
 * Runs an Argon2id verification against a dummy hash when a login email does not exist,
 * keeping response timing consistent with existing-user password mismatches.
 */
export async function burnPasswordVerifyTime(password: string): Promise<void> {
  try {
    const dummyHash = await getDummyHash();
    await argon2.verify(dummyHash, password || "constant-time-fallback");
  } catch {
    // Best-effort timing normalization only.
  }
}
