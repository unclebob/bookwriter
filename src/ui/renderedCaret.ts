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
  const start = sourceAtPoint(root, range.startContainer, range.startOffset, body);
  const end = mappedEnd(root, range, body);
  if (start == null || end == null) return null;
  const covered = coverBlocks(root, range, body, start, end);
  const anchor = selection.anchorNode === range.startContainer ? covered.from : covered.to;
  const head = selection.anchorNode === range.startContainer ? covered.to : covered.from;
  return { from: covered.from, to: covered.to, anchor, head };
}

/** Typing replaces the selected text and keeps a trailing paragraph break. */
export function rangeForEdit(body: string, from: number, to: number, kind: EditKind): { from: number; to: number } {
  if (kind !== "insert") return { from, to };
  return { from, to: withoutBreak(body, from, to) };
}

function mappedEnd(root: HTMLElement, range: Range, body: string): number | null {
  const mapped = sourceAtPoint(root, range.endContainer, range.endOffset, body);
  if (mapped != null) return mapped;
  return clampedSectionEnd(root, range, body);
}

function clampedSectionEnd(root: HTMLElement, range: Range, body: string): number | null {
  const startSection = sectionOf(range.startContainer);
  const endSection = sectionOf(range.endContainer);
  if (!startSection || !endSection || startSection === endSection) return null;
  if (!root.contains(endSection) || !atSectionStart(endSection, range.endContainer, range.endOffset)) return null;
  return body.length;
}

function atSectionStart(section: HTMLElement, node: Node, offset: number): boolean {
  if (offset !== 0) return false;
  if (node === section) return true;
  const first = section.firstChild;
  if (!first) return true;
  return first === node || first.contains(node);
}

function coverBlocks(
  root: HTMLElement,
  range: Range,
  body: string,
  start: number,
  end: number,
): { from: number; to: number } {
  const block = blockOf(root, range.startContainer);
  if (!block || !coversBlock(range, block)) return ordered(start, end);
  return ordered(blockStart(body, block), end);
}

function coversBlock(range: Range, block: Element): boolean {
  const visible = block.textContent;
  if (visible.length === 0) return range.intersectsNode(block);
  return range.toString().includes(visible);
}

function ordered(start: number, end: number): { from: number; to: number } {
  if (start > end) return { from: end, to: start };
  return { from: start, to: end };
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
  return sectionOffset(root, node, at, body);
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
  if (node === block && offset === 0) return true;
  const first = firstRun(block);
  if (!first) return node === block && offset === 0;
  return compareAt(first, node, offset) < 0;
}

function afterBlockContent(block: HTMLElement, node: Node, offset: number): boolean {
  if (node === block && offset === block.childNodes.length) return true;
  const last = lastRun(block);
  if (!last) return node === block && offset === block.childNodes.length;
  return compareAt(last, node, offset) > 0;
}

function offsetAmong(runs: HTMLElement[], node: Node, offset: number, body: string, block: HTMLElement): number | null {
  if (runs.length === 0) return blockStart(body, block);
  for (const run of runs) {
    if (beforeStart(run, node, offset)) return Number(run.dataset.src);
  }
  return runEnd(runs[runs.length - 1]);
}

function sectionOffset(root: HTMLElement, node: Node, offset: number, body: string): number | null {
  const section = ownedSection(root, node);
  if (!section) return null;
  return offsetInSection(section, node, offset, body);
}

function ownedSection(root: HTMLElement, node: Node): HTMLElement | null {
  const section = sectionOf(node);
  if (!section || !root.contains(section)) return null;
  return section;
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

function lastRun(block: HTMLElement): HTMLElement | null {
  const runs = runsIn(block);
  return runs.length === 0 ? null : runs[runs.length - 1];
}

function runEnd(run: HTMLElement): number {
  return Number(run.dataset.src) + run.textContent.length;
}

function sectionOf(node: Node): HTMLElement | null {
  return elementOf(node).closest<HTMLElement>("section[data-id]");
}

function elementOf(node: Node): Element {
  return node instanceof Element ? node : node.parentElement!;
}
