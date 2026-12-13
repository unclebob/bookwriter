import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import * as api from "./ui/tauriFs";

describe("window close", () => {
  it("grants the destroy the close box uses", async () => {
    const path = new URL("../src-tauri/capabilities/default.json", import.meta.url);
    const capability = JSON.parse(await readFile(path, "utf8")) as { permissions: string[] };
    expect(capability.permissions).toContain("core:window:allow-destroy");
  });

  it("does not grant a companion launcher", async () => {
    const path = new URL("../src-tauri/permissions/book.toml", import.meta.url);
    const permissions = await readFile(path, "utf8");
    expect(permissions).toContain("bridge_reply");
    expect(permissions).not.toContain("ensure_companion");
    expect(permissions).not.toContain("stop_companion");
    expect("ensureCompanion" in api).toBe(false);
    expect("stopCompanion" in api).toBe(false);
  });
});
