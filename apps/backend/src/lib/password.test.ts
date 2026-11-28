import { describe, expect, it } from "vitest";
import { DUMMY_HASH, hashPassword, needsRehash, verifyPassword } from "./password";

describe("password", () => {
  it("hashes in the versioned format at 100k iterations", async () => {
    expect(await hashPassword("secret")).toMatch(/^pbkdf2-sha256\$100000\$[^$]+\$[^$]+$/);
  });

  it("uses a fresh salt each time", async () => {
    expect(await hashPassword("secret")).not.toBe(await hashPassword("secret"));
  });

  it("verifies the right password and rejects a wrong one", async () => {
    const stored = await hashPassword("secret");
    expect(await verifyPassword("secret", stored)).toBe(true);
    expect(await verifyPassword("Secret", stored)).toBe(false);
  });

  it("rejects malformed hashes and counts above the Workers cap", async () => {
    expect(await verifyPassword("secret", "nonsense")).toBe(false);
    expect(await verifyPassword("secret", "pbkdf2-sha256$abc$AAAA$AAAA")).toBe(false);
    expect(await verifyPassword("secret", "pbkdf2-sha256$600000$AAAA$AAAA")).toBe(false);
  });

  it("never matches the dummy hash", async () => {
    expect(await verifyPassword("", DUMMY_HASH)).toBe(false);
  });

  it("flags hashes made with an older iteration count", async () => {
    expect(needsRehash(await hashPassword("secret"))).toBe(false);
    expect(needsRehash("pbkdf2-sha256$50000$AAAA$AAAA")).toBe(true);
    expect(needsRehash("nonsense")).toBe(false);
  });
});
