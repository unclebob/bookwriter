import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import type { TreeNode } from "../internals/model";
import {
  bridgeEditorId,
  bridgeHost,
  markBridgeDirty,
  opensDirty,
  parkedStateIn,
  parkedToWrite,
  readingUnchanged,
  saveReport,
  unsavedIds,
  writeParkedState,
  namedOpen,
  type ParkedFrame,
} from "./host";

const node = {
  kind: "section",
  header: { id: "inward", title: "Inward", synopsis: "", status: "draft", role: "body" },
  body: "",
  prefix: "010",
  slug: "inward",
  dir: "/book/manuscript",
  entryName: "010-inward.md",
  children: [],
} as TreeNode;

describe("bridge host", () => {
  it("uses the open book and an empty book the same way", () => {
    const rest = {
      openId: "inward" as string | null,
      editing: true,
      editorId: "inward" as string | null,
      view: null,
      dirty: new Set<string>(),
      parkedState: () => null,
      setParkedState: () => undefined,
      fs: {} as never,
      onEdited: () => undefined,
      now: () => "now",
    };
    const open = bridgeHost({ root: "/book", title: "Trial", nodes: [node] }, rest);
    expect(open.root).toBe("/book");
    expect(open.title).toBe("Trial");
    expect(open.nodes).toEqual([node]);
    const closed = bridgeHost(null, { ...rest, editing: false, openId: null, editorId: null });
    expect(closed.root).toBe("");
    expect(closed.title).toBe("");
    expect(closed.nodes).toEqual([]);
  });

  it("parks a section that is not the one being edited", () => {
    const parked = new Set<string>();
    expect(markBridgeDirty("inward", "inward", true, parked)).toBe("open");
    expect(parked.size).toBe(0);
    expect(markBridgeDirty("other", "inward", true, parked)).toBe("parked");
    expect(markBridgeDirty("inward", "inward", false, parked)).toBe("parked");
    expect([...parked].sort()).toEqual(["inward", "other"]);
    expect(opensDirty("open", false)).toBe(true);
    expect(opensDirty("parked", true)).toBe(true);
    expect(opensDirty("parked", false)).toBe(false);
  });

  it("names the editor section when markup is up and the rendered section otherwise", () => {
    expect(bridgeEditorId(true, "inward", "other")).toBe("inward");
    expect(bridgeEditorId(false, "inward", "other")).toBe("other");
    expect(bridgeEditorId(false, null, null)).toBeNull();
  });

  it("writes a parked section even when that section is the open reading buffer", () => {
    expect(parkedToWrite(["tyrell-gaines-2029"], "naming", null)).toEqual(["tyrell-gaines-2029"]);
    expect(parkedToWrite(["inward", "other"], "inward", null)).toEqual(["other"]);
    expect(parkedToWrite(["inward", "other"], "naming", "inward")).toEqual(["inward"]);
    expect(parkedToWrite(["inward", "other"], "naming", null)).toEqual(["inward", "other"]);
    expect(parkedToWrite(["tyrell-gaines-2029"], "tyrell-gaines-2029", null)).toEqual([]);
  });

  it("reports which dirty ids a save landed, including a named node", () => {
    expect(unsavedIds(["parked"], true, "open")).toEqual(["parked", "open"]);
    expect(unsavedIds(["parked"], false, "open")).toEqual(["parked"]);
    expect(unsavedIds([], true, null)).toEqual([]);
    expect(saveReport(["inward", "other"], ["other"], null, false)).toEqual({ saved: ["inward"], dirty: true });
    expect(saveReport(["inward"], [], "inward", false)).toEqual({ saved: ["inward"], dirty: false });
    expect(saveReport(["inward"], ["inward"], "inward", true)).toEqual({ saved: [], dirty: true });
    expect(namedOpen("inward", "inward", true, new Set())).toBe(true);
    expect(namedOpen("inward", "naming", true, new Set(["inward"]))).toBe(false);
    expect(readingUnchanged("same", "same", false)).toBe(true);
    expect(readingUnchanged("next", "same", false)).toBe(false);
    expect(readingUnchanged("same", "same", true)).toBe(false);
  });

  it("reads and replaces only the frames that hold that section", () => {
    const kept = EditorState.create({ doc: "kept" });
    const old = EditorState.create({ doc: "old" });
    const next = EditorState.create({ doc: "next" });
    const frames: ParkedFrame[] = [
      { id: "other", state: kept },
      { id: "inward", state: null },
      { id: "inward", state: old },
    ];
    expect(parkedStateIn(frames, "inward")).toBe(old);
    expect(parkedStateIn(frames, "missing")).toBeNull();
    writeParkedState(frames, "inward", next);
    expect(frames[0].state).toBe(kept);
    expect(frames[1].state).toBeNull();
    expect(frames[2].state).toBe(next);
  });

  it("reads the later visit when a section was left more than once", () => {
    const earlier = EditorState.create({ doc: "earlier visit" });
    const later = EditorState.create({ doc: "later visit" });
    const frames: ParkedFrame[] = [
      { id: "inward", state: earlier },
      { id: "other", state: EditorState.create({ doc: "other" }) },
      { id: "inward", state: later },
    ];
    expect(parkedStateIn(frames, "inward")).toBe(later);
  });
});
