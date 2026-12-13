import type { EditorState } from "@codemirror/state";
import type { TreeNode } from "../internals/model";
import type { LiveHost } from "./session";

export type ParkedFrame = { id: string; state: EditorState | null };

export type OpenBook = { root: string; title: string; nodes: TreeNode[] };

/** The fields the bridge reads, filled in from the window that has the book. */
export function bridgeHost(book: OpenBook | null, rest: Omit<LiveHost, "root" | "title" | "nodes">): LiveHost {
  return {
    root: book ? book.root : "",
    title: book ? book.title : "",
    nodes: book ? book.nodes : [],
    ...rest,
  };
}

export function markBridgeDirty(id: string, selected: string | null, editing: boolean, parked: Set<string>): "open" | "parked" {
  if (selected === id && editing) return "open";
  parked.add(id);
  return "parked";
}

export function opensDirty(kind: "open" | "parked", already: boolean): boolean {
  if (kind === "open") return true;
  return already;
}

export function bridgeEditorId(editing: boolean, selected: string | null, rendered: string | null): string | null {
  if (editing) return selected;
  return rendered;
}

export function parkedStateIn(frames: readonly ParkedFrame[], id: string): EditorState | null {
  for (const frame of frames) {
    if (frameHolds(frame, id)) return frame.state;
  }
  return null;
}

export function writeParkedState(frames: ParkedFrame[], id: string, state: EditorState): void {
  for (const frame of frames) {
    if (frameHolds(frame, id)) frame.state = state;
  }
}

function frameHolds(frame: ParkedFrame, id: string): boolean {
  return frame.id === id && frame.state !== null;
}
