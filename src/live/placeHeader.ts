import { findNode, type Header, type TreeNode } from "../internals/model";

/** Put a restored header on the named section. A missing id changes nothing. */
export function placeHeader(nodes: TreeNode[], id: string, header: Header): TreeNode | null {
  const found = findNode(nodes, id);
  if (!found) return null;
  found.node.header = header;
  return found.node;
}

/** The header form is showing this section. */
export function headerIsOpen(selectedId: string | null, editedId: string): boolean {
  return selectedId !== null && selectedId === editedId;
}
