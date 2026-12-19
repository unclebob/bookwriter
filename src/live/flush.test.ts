import { describe, expect, it } from "vitest";
import { flushUntilClean } from "./flush";

describe("flush until clean", () => {
  it("runs again when the first write leaves the buffer dirty", async () => {
    let dirty = true;
    let writes = 0;
    await flushUntilClean(async () => {
      writes += 1;
      if (writes === 1) return;
      dirty = false;
    }, () => dirty);
    expect(writes).toBe(2);
    expect(dirty).toBe(false);
  });

  it("stops when a write cannot clear dirty", async () => {
    let writes = 0;
    await flushUntilClean(async () => {
      writes += 1;
    }, () => true);
    expect(writes).toBe(2);
  });

  it("does nothing extra when the first write clears dirty", async () => {
    let dirty = true;
    let writes = 0;
    await flushUntilClean(async () => {
      writes += 1;
      dirty = false;
    }, () => dirty);
    expect(writes).toBe(1);
  });
});
