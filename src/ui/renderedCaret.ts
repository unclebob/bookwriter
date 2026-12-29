import { lineOffset } from "./locate";

type EditKind = "insert" | "backspace" | "delete" | "cut";

/** Source offset of a DOM point in a rendered preview or reading pane. */
export function sourceAtPoint(root: HTMLElement, node: Node | null, offset: number, body: string): number | null {
  if (node == null) return null;
  if (!pointInRoot(root, node)) return null;
  if (inChrome(node)) return null;
  const host = closestIn(root, node, "[data-src]");
  if (host) return hostOffset(host, node, offset);
  return boundaryOffset(root, node, offset, body);
}

/** Source range of a rendered selection, expanded to whole blocks when the selection covers them. */
export function selectionOffsets(
  root: HTMLElement,
  selection: Selection,
  body: string,
): { from: number; to: number; anchor: number; head: number } | null {
  if (selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!allowedSections(root, range)) return null;
  const start = sourceAtPoint(root, range.startContainer, range.startOffset, body);
  const end = mappedEnd(root, range, body);
  if (start == null || end == null) return null;
  const covered = coverBlocks(root, range, body, start, end);
  return { from: covered.from, to: covered.to, ...directed(selection, range, covered) };
}

function directed(
  selection: Selection,
  range: Range,
  covered: { from: number; to: number },
): { anchor: number; head: number } {
  if (forwardSelection(selection, range)) return { anchor: covered.from, head: covered.to };
  return { anchor: covered.to, head: covered.from };
}

function forwardSelection(selection: Selection, range: Range): boolean {
  return selection.anchorNode === range.startContainer && selection.anchorOffset === range.startOffset;
}

/** Typing replaces the selected text and keeps a trailing paragraph break. */
export function rangeForEdit(body: string, from: number, to: number, kind: EditKind): { from: number; to: number } {
  const span = ordered(from, to);
  if (kind !== "insert") return span;
  return { from: span.from, to: withoutBreak(body, span.from, span.to) };
}

function allowedSections(root: HTMLElement, range: Range): boolean {
  const startSection = sectionOf(range.startContainer);
  const endSection = sectionOf(range.endContainer);
  if (!startSection || !endSection) return false;
  if (startSection === endSection) return true;
  if (followingSection(startSection) !== endSection) return false;
  if (!atSectionStart(endSection, range.endContainer, range.endOffset)) return false;
  const block = blockOf(root, range.startContainer);
  return block != null && coversBlock(range, block);
}

function followingSection(section: HTMLElement): HTMLElement | null {
  let node = section.nextElementSibling;
  while (node && !node.matches("section[data-id]")) node = node.nextElementSibling;
  return node instanceof HTMLElement ? node : null;
}

function mappedEnd(root: HTMLElement, range: Range, body: string): number | null {
  const endSection = sectionOf(range.endContainer);
  const startSection = sectionOf(range.startContainer);
  if (startSection && endSection && startSection !== endSection) return body.length;
  return sourceAtPoint(root, range.endContainer, range.endOffset, body);
}

function atSectionStart(section: HTMLElement, node: Node, offset: number): boolean {
  const lead = section.ownerDocument.createRange();
  lead.selectNodeContents(section);
  lead.setEnd(node, offset);
  return lead.toString().trim() === "";
}

function coverBlocks(
  root: HTMLElement,
  range: Range,
  body: string,
  start: number,
  end: number,
): { from: number; to: number } {
  if (range.collapsed) return ordered(start, end);
  const block = blockOf(root, range.startContainer);
  if (!block || !coversBlock(range, block)) return ordered(start, end);
  if (!endsAtFollowingBoundary(range, block)) return ordered(blockStart(body, block), end);
  return ordered(blockStart(body, block), separatorEnd(body, block));
}

function endsAtFollowingBoundary(range: Range, block: HTMLElement): boolean {
  if (block.contains(range.endContainer)) return true;
  const next = followingBlock(block);
  if (next) return startsAt(range, next);
  return atNextSectionBoundary(range, block);
}

function followingBlock(block: HTMLElement): HTMLElement | null {
  const section = sectionOf(block);
  if (!section) return null;
  const found = [...section.querySelectorAll<HTMLElement>("[data-line]")].find((candidate) => follows(block, candidate));
  if (!found) return null;
  return found;
}

function follows(block: HTMLElement, candidate: HTMLElement): boolean {
  return (block.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

function startsAt(range: Range, block: Element): boolean {
  if (!block.contains(range.endContainer)) return false;
  const lead = block.ownerDocument.createRange();
  lead.selectNodeContents(block);
  lead.setEnd(range.endContainer, range.endOffset);
  return lead.toString().length === 0;
}

function atNextSectionBoundary(range: Range, block: HTMLElement): boolean {
  return sectionOf(range.endContainer) !== sectionOf(block);
}

function endsInsideBlock(range: Range, block: Element): boolean {
  if (!block.contains(range.endContainer)) return false;
  const rest = block.ownerDocument.createRange();
  rest.selectNodeContents(block);
  rest.setStart(range.endContainer, range.endOffset);
  return rest.toString().length > 0;
}

function separatorEnd(body: string, block: HTMLElement): number {
  let at = blockLimit(body, block);
  while (blankLine(body, at)) {
    const next = lineOffset(body, lineIndex(body, at) + 1);
    if (next <= at) return at;
    at = next;
  }
  return at;
}

function blankLine(body: string, at: number): boolean {
  if (at >= body.length) return false;
  return body.slice(at).split("\n")[0].trim() === "";
}

function lineIndex(body: string, at: number): number {
  return body.slice(0, at).split("\n").length - 1;
}

function coversBlock(range: Range, block: Element): boolean {
  if (!startsBlock(range, block)) return false;
  return !endsInsideBlock(range, block);
}

function startsBlock(range: Range, block: Element): boolean {
  const lead = block.ownerDocument.createRange();
  lead.selectNodeContents(block);
  lead.setEnd(range.startContainer, range.startOffset);
  return lead.toString().length === 0;
}

function ordered(start: number, end: number): { from: number; to: number } {
  return { from: Math.min(start, end), to: Math.max(start, end) };
}

function withoutBreak(body: string, from: number, to: number): number {
  let end = to;
  while (end !== from && body[end - 1] === "\n") end -= 1;
  return end;
}

function pointInRoot(root: HTMLElement, node: Node): boolean {
  return root.contains(node);
}

function inChrome(node: Node): boolean {
  const element = elementOf(node);
  if (element.closest(".chapter-number, .kicker, .page-break")) return true;
  return untitledHeading(element);
}

function untitledHeading(element: Element): boolean {
  const heading = element.closest("h1, h2, h3, h4, h5, h6");
  if (!heading) return false;
  return heading.querySelector("[data-src]") == null;
}

function closestIn(root: HTMLElement, node: Node, selector: string): HTMLElement | null {
  const found = elementOf(node).closest<HTMLElement>(selector);
  if (found == null) return null;
  if (!root.contains(found)) return null;
  return found;
}

function hostOffset(host: HTMLElement, node: Node, offset: number): number | null {
  const local = localOffset(host, node, offset);
  if (local == null) return null;
  return Number(host.dataset.src) + local;
}

function localOffset(host: HTMLElement, node: Node, offset: number): number | null {
  if (host.classList.contains("caret-slot")) return 0;
  if (!host.contains(node)) return null;
  return textBefore(host, node, clampedOffset(node, offset));
}

function clampedOffset(node: Node, offset: number): number {
  const max = node instanceof Text ? node.length : node.childNodes.length;
  if (!Number.isFinite(offset)) return 0;
  return Math.max(0, Math.min(max, Math.trunc(offset)));
}

function textBefore(host: HTMLElement, node: Node, offset: number): number {
  const walker = host.ownerDocument.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  return countBefore(walker, node, offset, 0);
}

function countBefore(walker: TreeWalker, node: Node, offset: number, seen: number): number {
  const text = walker.nextNode();
  if (!(text instanceof Text)) return seen;
  return takeText(walker, text, node, offset, seen);
}

function takeText(walker: TreeWalker, text: Text, node: Node, offset: number, seen: number): number {
  const place = compareAt(text, node, offset);
  if (place < 0) return seen;
  if (place === 0) return seen + offset;
  return countBefore(walker, node, offset, seen + text.length);
}

function compareAt(target: Node, node: Node, offset: number): number {
  const range = target.ownerDocument!.createRange();
  range.selectNodeContents(target);
  return range.comparePoint(node, offset);
}

function boundaryOffset(root: HTMLElement, node: Node, offset: number, body: string): number | null {
  const at = clampedOffset(node, offset);
  const block = blockOf(root, node);
  if (block) return blockOffset(block, node, at, body);
  return sectionOffset(node, at, body);
}

function blockOf(root: HTMLElement, node: Node): HTMLElement | null {
  return closestIn(root, node, "[data-line]");
}

function blockOffset(block: HTMLElement, node: Node, offset: number, body: string): number | null {
  if (beforeBlockContent(block, node, offset)) return blockStart(body, block);
  if (afterBlockContent(block, node, offset)) return blockLimit(body, block);
  return offsetAmong(runsIn(block), node, offset, body, block);
}

function beforeBlockContent(block: HTMLElement, node: Node, offset: number): boolean {
  const first = firstRun(block);
  if (!first) return false;
  return compareAt(first, node, offset) === -1;
}

function afterBlockContent(block: HTMLElement, node: Node, offset: number): boolean {
  return node === block && offset === block.childNodes.length;
}

function offsetAmong(runs: HTMLElement[], node: Node, offset: number, body: string, block: HTMLElement): number | null {
  if (runs.length === 0) return blockStart(body, block);
  for (const run of runs) {
    if (beforeStart(run, node, offset)) return Number(run.dataset.src);
  }
  return blockLimit(body, block);
}

function sectionOffset(node: Node, offset: number, body: string): number | null {
  const section = sectionOf(node);
  if (!section) return null;
  return offsetInSection(section, node, offset, body);
}

function offsetInSection(section: HTMLElement, node: Node, offset: number, body: string): number | null {
  const blocks = [...section.querySelectorAll<HTMLElement>("[data-line]")];
  if (blocks.length === 0) return null;
  const before = firstBlockBefore(blocks, node, offset, body);
  if (before != null) return before;
  return blockLimit(body, blocks[blocks.length - 1]);
}

function firstBlockBefore(blocks: HTMLElement[], node: Node, offset: number, body: string): number | null {
  for (const block of blocks) {
    if (beforeStart(block, node, offset)) return blockStart(body, block);
  }
  return null;
}

function beforeStart(run: HTMLElement, node: Node, offset: number): boolean {
  return compareAt(run, node, offset) !== 1;
}

function blockStart(body: string, block: HTMLElement): number {
  return lineOffset(body, Number(block.dataset.line));
}

function blockLimit(body: string, block: HTMLElement): number {
  return lineOffset(body, Number(block.dataset.end));
}

function runsIn(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("[data-src]")];
}

function firstRun(block: HTMLElement): HTMLElement | null {
  const runs = runsIn(block);
  return runs.length === 0 ? null : runs[0];
}

function sectionOf(node: Node): HTMLElement | null {
  return elementOf(node).closest<HTMLElement>("section[data-id]");
}

function elementOf(node: Node): Element {
  return node instanceof Element ? node : node.parentElement!;
}
