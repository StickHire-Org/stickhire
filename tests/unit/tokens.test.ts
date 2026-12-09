import { describe, expect, it } from "vitest";
import { hashToken, newToken } from "@/lib/candidate-links";

describe("candidate link tokens", () => {
  it("are 256 bits of randomness, URL-safe", () => {
    const token = newToken();
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("are unique", () => {
    const tokens = new Set(Array.from({ length: 1000 }, newToken));
    expect(tokens.size).toBe(1000);
  });

  it("hash to a fixed 32-byte SHA-256 digest", () => {
    const token = newToken();
    expect(hashToken(token)).toHaveLength(32);
    expect(hashToken(token).equals(hashToken(token))).toBe(true);
    expect(hashToken(token).equals(hashToken(newToken()))).toBe(false);
  });
});
