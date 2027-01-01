import { EditorSelection, EditorState } from "@codemirror/state";
import { findNode, type TreeNode } from "../internals/model";
import { changedSpan } from "./commands";
import { caretLocal } from "./renderedEdit";

/** The writer's place when an outside edit arrives. */
export type HeldPlace = {
  anchor: number;
  head: number;
};

export type HeldRendered = HeldPlace & {
  id: string;
};

export type HeldView = {
  markdownScroll: number;
  previewScroll: number;
  readingScroll: number;
  outlineScroll: number;
  markdown: HeldPlace;
  rendered: HeldRendered | null;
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

export function captureHeldView(
  panes: ViewPanes,
  markdown: HeldPlace,
  rendered: HeldRendered | null,
): HeldView {
  return {
    markdownScroll: panes.markdown.scrollTop,
    previewScroll: panes.preview.scrollTop,
    readingScroll: panes.reading.scrollTop,
    outlineScroll: panes.outline.scrollTop,
    markdown,
    rendered,
  };
}

/** Put the held caret, selection, and scroll back after an outside edit redraws the panes. */
export function restoreHeldView(
  held: HeldView,
  before: string,
  after: string,
  panes: ViewPanes,
  body: string,
): void {
  restoreRendered(held, before, after, panes, body);
  restoreScrolls(held, panes);
}

export function restoreScrolls(held: HeldView, panes: ViewPanes): void {
  panes.markdown.scrollTop = held.markdownScroll;
  panes.preview.scrollTop = held.previewScroll;
  panes.reading.scrollTop = held.readingScroll;
  panes.outline.scrollTop = held.outlineScroll;
}

function restoreRendered(
  held: HeldView,
  before: string,
  after: string,
  panes: ViewPanes,
  body: string,
): void {
  if (!held.rendered) return;
  const root = renderedRoot(panes, held.rendered.id);
  if (!root) return;
  const mapped = mappedRendered(held.rendered, before, after, body);
  placeRenderedRange(root, held.rendered.id, mapped);
}

function mappedRendered(rendered: HeldRendered, before: string, after: string, body: string): HeldPlace {
  if (before === after) return clampPlace(body, rendered);
  return clampPlace(body, mapHeldPlace(before, after, rendered));
}

function clampPlace(body: string, place: HeldPlace): HeldPlace {
  return { anchor: clamp(body, place.anchor), head: clamp(body, place.head) };
}

export function renderedPane(panes: ViewPanes, id: string): HTMLElement | null {
  return visiblePane(panes, id) ?? hiddenPane(panes, id);
}

function visiblePane(panes: ViewPanes, id: string): HTMLElement | null {
  if (visibleSection(panes.reading, id)) return panes.reading;
  if (visibleSection(panes.preview, id)) return panes.preview;
  return null;
}

function hiddenPane(panes: ViewPanes, id: string): HTMLElement | null {
  if (sectionIn(panes.reading, id)) return panes.reading;
  if (sectionIn(panes.preview, id)) return panes.preview;
  return null;
}

function renderedRoot(panes: ViewPanes, id: string): HTMLElement | null {
  return renderedPane(panes, id);
}

function visibleSection(root: HTMLElement, id: string): boolean {
  return !root.hidden && sectionIn(root, id);
}

function sectionIn(root: HTMLElement, id: string): boolean {
  return sectionNamed(root, id) != null;
}

function sectionNamed(root: HTMLElement, id: string): HTMLElement | null {
  for (const section of root.querySelectorAll<HTMLElement>("section[data-id]")) {
    if (section.dataset.id === id) return section;
  }
  return null;
}

function placeRenderedRange(root: HTMLElement, id: string, place: HeldPlace): void {
  const section = sectionNamed(root, id) ?? root;
  const anchor = pointAt(section, place.anchor);
  const head = pointAt(section, place.head);
  if (!anchor || !head) return;
  applyRange(root, anchor, head);
}

function pointAt(root: HTMLElement, offset: number): { node: Text; offset: number } | null {
  const placed = caretLocal(domRuns(root), offset);
  if (!placed) return null;
  const host = root.querySelector<HTMLElement>(`[data-src="${placed.src}"]`);
  if (!host) return null;
  return textPoint(host, placed.local);
}

function domRuns(root: HTMLElement): Array<{ src: number; text: string }> {
  return [...root.querySelectorAll<HTMLElement>("[data-src]")].map((el) => ({
    src: Number(el.dataset.src),
    text: el.textContent ?? "",
  }));
}

export function textPoint(el: HTMLElement, local: number): { node: Text; offset: number } | null {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  return stepText(walker, local, 0);
}

/** The body the held caret is standing in. */
export function heldSectionBody(
  renderedId: string | null,
  editorBody: string,
  editorHolds: boolean,
  storedBody: string,
): string {
  if (!renderedId) return editorBody;
  if (editorHolds) return editorBody;
  return storedBody;
}

export function editorHoldsSection(editing: boolean, selectedId: string | null, renderedOwner: string | null, id: string): boolean {
  if (editing && selectedId === id) return true;
  return renderedOwner === id;
}

export function mappedMarkdownPlace(before: string, after: string, place: HeldPlace): HeldPlace | null {
  if (before === after) return null;
  return mapHeldPlace(before, after, place);
}

export function samePlace(left: HeldPlace, right: HeldPlace): boolean {
  return left.anchor === right.anchor && left.head === right.head;
}

export type RenderedFocus = "preview" | "reading" | null;

export function pickRenderedRoot(
  focus: RenderedFocus,
  readingOpen: boolean,
  previewOpen: boolean,
  readingHasSelection: boolean,
  previewHasSelection: boolean,
): RenderedFocus {
  if (focus) return focus;
  if (readingOpen && readingHasSelection) return "reading";
  if (previewOpen && previewHasSelection) return "preview";
  return null;
}

export function heldRendered(caret: HeldPlace | null, id: string | null): HeldRendered | null {
  if (!caret || !id) return null;
  return { id, anchor: caret.anchor, head: caret.head };
}

export function selectionInside(rangeCount: number, contained: boolean): boolean {
  return rangeCount > 0 && contained;
}

export function storedNodeBody(body: string | null): string {
  return body ?? "";
}

export function caretSectionId(id: string | null | undefined): string | null {
  if (!id) return null;
  return id;
}

export function selectionRangeCount(selection: { rangeCount: number } | null): number {
  if (!selection) return 0;
  return selection.rangeCount;
}

export function renderedPlaceId(rendered: HeldRendered | null): string | null {
  return caretSectionId(rendered?.id);
}

export function selectionContains(rangeCount: number, contained: boolean): boolean {
  return rangeCount > 0 && contained;
}

export function paneFor(name: RenderedFocus, reading: HTMLElement, preview: HTMLElement): HTMLElement | null {
  if (name === "reading") return reading;
  if (name === "preview") return preview;
  return null;
}

export function rangeInRoot(root: HTMLElement, selection: Selection | null): boolean {
  if (!hasRange(selection)) return false;
  return root.contains(selection.getRangeAt(0).startContainer);
}

function hasRange(selection: Selection | null): selection is Selection {
  return selection != null && selection.rangeCount > 0;
}

export function nodeNamed(nodes: TreeNode[] | null, id: string | null): TreeNode | null {
  if (!nodes || !id) return null;
  return foundNode(nodes, id);
}

function foundNode(nodes: TreeNode[], id: string): TreeNode | null {
  return findNode(nodes, id)?.node ?? null;
}

function stepText(walker: TreeWalker, local: number, seen: number): { node: Text; offset: number } | null {
  const node = walker.nextNode();
  if (!(node instanceof Text)) return null;
  const next = seen + node.length;
  if (local <= next) return { node, offset: local - seen };
  return stepText(walker, local, next);
}

function applyRange(
  root: HTMLElement,
  anchor: { node: Text; offset: number },
  head: { node: Text; offset: number },
): void {
  const selection = root.ownerDocument.getSelection();
  if (!selection) return;
  selection.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
}

function clamp(text: string, offset: number): number {
  return Math.max(0, Math.min(offset, text.length));
}
