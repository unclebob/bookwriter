/** Source offset of a DOM point in a rendered preview or reading pane. */
export function sourceAtPoint(root: HTMLElement, node: Node | null, offset: number): number | null {
  if (node == null) return null;
  if (!pointInRoot(root, node)) return null;
  if (inChrome(node)) return null;
  const host = closestIn(root, node, "[data-src]");
  if (host) return hostOffset(host, node, offset);
  return boundaryOffset(root, node, offset);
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

function boundaryOffset(root: HTMLElement, node: Node, offset: number): number | null {
  const at = clampedOffset(node, offset);
  const block = closestIn(root, node, "[data-line]");
  if (block) return blockOffset(block, node, at);
  return sectionOffset(root, node, at);
}

function sectionOffset(root: HTMLElement, node: Node, offset: number): number | null {
  const section = closestIn(root, node, "section[data-id]");
  if (section == null) return null;
  return offsetAmong(runsIn(section), node, offset);
}

function blockOffset(block: HTMLElement, node: Node, offset: number): number | null {
  const runs = runsIn(block);
  if (runs.length === 0) return sectionOffset(block, node, offset);
  if (beforeStart(runs[0], node, offset)) return Number(runs[0].dataset.src);
  return runEnd(runs[runs.length - 1]);
}

function beforeStart(run: HTMLElement, node: Node, offset: number): boolean {
  return compareAt(run, node, offset) !== 1;
}

function runsIn(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("[data-src]")];
}

function offsetAmong(runs: HTMLElement[], node: Node, offset: number): number | null {
  if (runs.length === 0) return null;
  for (const run of runs) {
    if (beforeStart(run, node, offset)) return Number(run.dataset.src);
  }
  return runEnd(runs[runs.length - 1]);
}

function runEnd(run: HTMLElement): number {
  return Number(run.dataset.src) + run.textContent.length;
}

function elementOf(node: Node): Element {
  return node instanceof Element ? node : node.parentElement!;
}
