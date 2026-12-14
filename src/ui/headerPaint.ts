import type { Header } from "../internals/model";

/** The outline row and the header form show this header. */
export function reflectHeader(root: ParentNode, header: Header, unit: string, outlineTitle: string): void {
  setValue(root, "#field-title", header.title);
  setValue(root, "#field-synopsis", header.synopsis);
  setValue(root, "#field-status", header.status);
  setValue(root, "#field-role", header.role);
  checkUnit(root, unit);
  paintOutline(root, header, outlineTitle);
}

function setValue(root: ParentNode, selector: string, value: string): void {
  const field = root.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector);
  if (!field) return;
  field.value = value;
}

function checkUnit(root: ParentNode, unit: string): void {
  for (const input of root.querySelectorAll<HTMLInputElement>('input[name="unit"]')) {
    input.checked = input.value === unit;
  }
}

function paintOutline(root: ParentNode, header: Header, outlineTitle: string): void {
  const row = rowFor(root, header.id);
  if (!row) return;
  const title = row.querySelector(".title");
  if (title) title.textContent = outlineTitle;
  const synopsis = row.querySelector(".synopsis");
  if (synopsis) synopsis.textContent = header.synopsis;
}

function rowFor(root: ParentNode, id: string): HTMLElement | null {
  for (const row of root.querySelectorAll<HTMLElement>("[data-id]")) {
    if (row.dataset.id === id) return row;
  }
  return null;
}
