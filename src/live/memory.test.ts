import { describe, expect, it } from "vitest";
import { memoryFs } from "./memory";

describe("memory filesystem", () => {
  it("lists a nested file under the directories implied by its path", async () => {
    const fs = memoryFs(new Map([["/book/manuscript/010-group/010-child.md", "hello"]]));
    expect(await fs.readDir("/book/manuscript")).toEqual([{ name: "010-group", kind: "dir" }]);
    expect(await fs.readDir("/book/manuscript/010-group")).toEqual([{ name: "010-child.md", kind: "file" }]);
    expect(await fs.readText("/book/manuscript/010-group/010-child.md")).toBe("hello");
    await expect(fs.readDir("/")).rejects.toThrow(/ENOENT/);
    await expect(fs.readDir("/missing")).rejects.toThrow(/ENOENT/);
    await expect(fs.writeText("/book/nope", "x")).rejects.toThrow(/cannot be written/);
  });
});