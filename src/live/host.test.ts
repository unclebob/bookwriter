import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import type { TreeNode } from "../internals/model";
import { bridgeEditorId, bridgeHost, markBridgeDirty, opensDirty, parkedStateIn, writeParkedState, type ParkedFrame } from "./host";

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
});
