import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { contentHash, storeWord } from "./hash";

describe("content hash", () => {
  it("matches SHA-256 of the section text", () => {
    for (const text of ["", "abc", "A dependency points inward.\n"]) {
      expect(contentHash(text)).toBe(createHash("sha256").update(text).digest("hex"));
    }
    const words = new Uint32Array(2);
    storeWord(words, 0, 7);
    storeWord(words, 1, 8);
    expect([...words]).toEqual([7, 8]);
    expect(() => storeWord(words, -1, 1)).toThrow(/sha word/);
    expect(() => storeWord(words, 2, 1)).toThrow(/sha word/);
  });
});
