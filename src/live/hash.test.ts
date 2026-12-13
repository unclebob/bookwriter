import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { contentHash } from "./hash";

describe("content hash", () => {
  it("matches SHA-256 of the section text", () => {
    for (const text of ["", "abc", "A dependency points inward.\n"]) {
      expect(contentHash(text)).toBe(createHash("sha256").update(text).digest("hex"));
    }
  });
});
