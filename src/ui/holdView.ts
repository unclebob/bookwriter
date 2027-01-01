import { EditorSelection, EditorState } from "@codemirror/state";
import { changedSpan } from "./commands";
import { caretLocal } from "./renderedEdit";

/** The writer's place when an outside edit arrives. */
export type HeldPlace = {
  anchor: number;
  head: number;
};

export type HeldView = {
  markdownScroll: number;
  previewScroll: number;
  readingScroll: number;
  outlineScroll: number;
  markdown: HeldPlace;
  rendered: HeldPlace | null;
};

export type ViewPanes = {
  markdown: HTMLElement;
  preview: HTMLElement;
  reading: HTMLElement;
  outline: HTMLElement;
};

/** Shift a held caret or selection so it stays on the same words after the text changes. */
export function mapHeldPlace(before: string, after: string, place: HeldPlace): HeldPlace {
  const state = EditorState.create({
    doc: before,
    selection: EditorSelection.range(clamp(before, place.anchor), clamp(before, place.head)),
  });
  const next = state.update({ changes: changedSpan(before, after) }).state.selection.main;
  return { anchor: next.anchor, head: next.head };
}

function clamp(text: string, offset: number): number {
  return Math.max(0, Math.min(offset, text.length));
}

/**
 * Today's window redraws the preview and reading panes and does not put the
 * held place back. The tests describe the hold the window must keep.
 */
export function restoreHeldView(
  held: HeldView,
  before: string,
  after: string,
  panes: ViewPanes,
  body: string,
): void {
  void held;
  void before;
  void after;
  void panes;
  void body;
  void caretLocal;
}
