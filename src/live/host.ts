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

/**
 * Parked ids the closed-node writer must save.
 * The open selection is written from the live buffer, unless `only` names a different node.
 */
export function parkedToWrite(parked: readonly string[], openId: string | null, only: string | null): string[] {
  return parked.filter((id) => parkedWanted(id, openId, only));
}

function parkedWanted(id: string, openId: string | null, only: string | null): boolean {
  if (only != null && id !== only) return false;
  if (only != null) return true;
  return id !== openId;
}

/** Ids that still have an unsaved buffer: parked nodes, plus the open node when it is dirty. */
export function unsavedIds(parked: Iterable<string>, dirty: boolean, openId: string | null): string[] {
  const ids = new Set(parked);
  if (dirty && openId) ids.add(openId);
  return [...ids];
}

/** Ids that were dirty before a save and are clean after it. */
export function landedIds(before: readonly string[], after: readonly string[], nodeId: string | null): string[] {
  return before.filter((id) => landedId(id, after, nodeId));
}

function landedId(id: string, after: readonly string[], nodeId: string | null): boolean {
  if (after.includes(id)) return false;
  return nodeId == null || id === nodeId;
}

/** The open selection is saved from the live buffer when it is the named node and still dirty. */
export function namedOpen(nodeId: string, selected: string | null, dirty: boolean, parked: ReadonlySet<string>): boolean {
  return selected === nodeId && (dirty || parked.has(nodeId));
}

export function readingUnchanged(body: string, stored: string, parked: boolean): boolean {
  return body === stored && !parked;
}

export function saveReport(
  before: readonly string[],
  after: readonly string[],
  nodeId: string | null,
  titleDirty: boolean,
): { saved: string[]; dirty: boolean } {
  return { saved: landedIds(before, after, nodeId), dirty: after.length > 0 || titleDirty };
}

export function parkedStateIn(frames: readonly ParkedFrame[], id: string): EditorState | null {
  let found: EditorState | null = null;
  for (const frame of frames) {
    if (frameHolds(frame, id)) found = frame.state;
  }
  return found;
}

export function writeParkedState(frames: ParkedFrame[], id: string, state: EditorState): void {
  for (const frame of frames) {
    if (frameHolds(frame, id)) frame.state = state;
  }
}

function frameHolds(frame: ParkedFrame, id: string): boolean {
  return frame.id === id && frame.state !== null;
}
