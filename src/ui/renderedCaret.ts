/** Source offset of a DOM point in a rendered preview or reading pane. */
export function sourceAtPoint(root: HTMLElement, node: Node | null, offset: number): number | null {
  const host = hostOf(root, node);
  if (!host) return null;
  return srcPlus(host, node, offset);
}

function hostOf(root: HTMLElement, node: Node | null): HTMLElement | null {
  const element = elementNode(node);
  if (!element) return null;
  return closestSource(root, element);
}

function closestSource(root: HTMLElement, element: Element): HTMLElement | null {
  const host = element.closest<HTMLElement>("[data-src]");
  if (!inside(root, host)) return null;
  return host;
}

function inside(root: HTMLElement, host: HTMLElement | null): host is HTMLElement {
  return host != null && root.contains(host);
}

function srcPlus(host: HTMLElement, node: Node | null, offset: number): number | null {
  const local = localOffset(host, node, offset);
  if (local == null) return null;
  return Number(host.dataset.src) + local;
}

function localOffset(host: HTMLElement, node: Node | null, offset: number): number | null {
  if (!node) return null;
  if (host.classList.contains("caret-slot")) return 0;
  return countedOffset(host, node, offset);
}

function countedOffset(host: HTMLElement, node: Node, offset: number): number | null {
  const walker = host.ownerDocument.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  return countTo(walker, node, offset, 0);
}

function countTo(walker: TreeWalker, target: Node, offset: number, seen: number): number | null {
  const node = walker.nextNode();
  if (!(node instanceof Text)) return null;
  return countNode(walker, node, target, offset, seen);
}

function countNode(walker: TreeWalker, node: Text, target: Node, offset: number, seen: number): number | null {
  if (node === target) return seen + offset;
  return countTo(walker, target, offset, seen + node.length);
}

function elementNode(node: Node | null): Element | null {
  if (node instanceof Element) return node;
  return parentOf(node);
}

function parentOf(node: Node | null): Element | null {
  if (node instanceof Text) return parentElementOf(node);
  return null;
}

function parentElementOf(node: Node | null): Element | null {
  if (!node) return null;
  return node.parentElement;
}
