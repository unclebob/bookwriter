import { describe, expect, it } from "vitest";
import { FILE_SAVE_ACCELERATOR, formatAccelerator, isSaveChord } from "./keys";

describe("menu shortcuts", () => {
  it("writes Mac modifiers in the standard order", () => {
    expect(formatAccelerator("CmdOrCtrl+O", true)).toBe("⌘O");
    expect(formatAccelerator("CmdOrCtrl+Shift+E", true)).toBe("⇧⌘E");
    expect(formatAccelerator("CmdOrCtrl+Alt+F", true)).toBe("⌥⌘F");
    expect(formatAccelerator("CmdOrCtrl+Shift+G", true)).toBe("⇧⌘G");
    expect(formatAccelerator("CmdOrCtrl+B", true)).toBe("⌘B");
    expect(formatAccelerator("Ctrl+Shift+E", true)).toBe("⌃⇧E");
  });

  it("writes Ctrl for other platforms", () => {
    expect(formatAccelerator("CmdOrCtrl+O", false)).toBe("Ctrl+O");
    expect(formatAccelerator("CmdOrCtrl+Shift+E", false)).toBe("Ctrl+Shift+E");
  });

  it("names Save with the same accelerator the File menu uses", () => {
    expect(FILE_SAVE_ACCELERATOR).toBe("CmdOrCtrl+S");
    expect(formatAccelerator(FILE_SAVE_ACCELERATOR, true)).toBe("⌘S");
    expect(formatAccelerator(FILE_SAVE_ACCELERATOR, false)).toBe("Ctrl+S");
  });
});

describe("save chord", () => {
  it("treats Cmd+S and Ctrl+S as save, including a capital S", () => {
    expect(isSaveChord({ key: "s", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false })).toBe(true);
    expect(isSaveChord({ key: "S", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false })).toBe(true);
  });

  it("ignores a bare S, Shift, Alt, and other keys", () => {
    expect(isSaveChord({ key: "s", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })).toBe(false);
    expect(isSaveChord({ key: "s", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true })).toBe(false);
    expect(isSaveChord({ key: "s", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false })).toBe(false);
    expect(isSaveChord({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false })).toBe(false);
  });
});
