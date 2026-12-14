import { STATUSES, UNITS, type Header, type Role, type Status, type Unit } from "../internals/model";

const FIELDS = ["title", "synopsis", "status", "role", "unit"] as const;
type Field = (typeof FIELDS)[number];

export type AppliedFrontmatter = { ok: true; header: Header } | { ok: false; message: string };

/**
 * Merge a field map onto a header.
 * Named fields change. Every other field stays, so its canonical line stays too.
 * `id` is the section's identity and is not a field this merge accepts.
 */
export function applyFrontmatter(header: Header, raw: unknown): AppliedFrontmatter {
  const record = frontmatterRecord(raw);
  if (!record.ok) return record;
  const entries = Object.entries(record.fields);
  if (entries.length === 0) return { ok: false, message: "frontmatter needs a field to change." };
  return mergeFields(header, entries);
}

export function copyHeader(header: Header): Header {
  return { ...header };
}

export function sameHeader(left: Header, right: Header): boolean {
  return (
    left.id === right.id &&
    left.title === right.title &&
    left.synopsis === right.synopsis &&
    left.status === right.status &&
    left.role === right.role &&
    left.unit === right.unit &&
    left.break === right.break
  );
}

function frontmatterRecord(raw: unknown): { ok: true; fields: Record<string, unknown> } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "frontmatter must be a map of fields." };
  return { ok: true, fields: raw as Record<string, unknown> };
}

function mergeFields(header: Header, entries: Array<[string, unknown]>): AppliedFrontmatter {
  const next = copyHeader(header);
  for (const [key, value] of entries) {
    const written = setField(next, key, value);
    if (!written.ok) return written;
  }
  return { ok: true, header: next };
}

function setField(header: Header, key: string, value: unknown): AppliedFrontmatter | { ok: true } {
  if (!knownField(key)) return { ok: false, message: fieldMessage(key) };
  if (typeof value !== "string") return { ok: false, message: `Frontmatter field ${key} must be a string.` };
  return writeField(header, key, value);
}

function knownField(key: string): key is Field {
  return (FIELDS as readonly string[]).includes(key);
}

function fieldMessage(key: string): string {
  if (key === "id") return "The id stays with the section. edit_node does not change it.";
  return `Frontmatter has no field "${key}". Fields are title, synopsis, status, role, and unit.`;
}

function writeField(header: Header, key: Field, value: string): AppliedFrontmatter | { ok: true } {
  if (key === "title" || key === "synopsis") return setText(header, key, value);
  if (key === "status") return writeChoice(header, key, value, STATUSES, "Status");
  if (key === "role") return writeRole(header, value);
  return writeChoice(header, "unit", value, UNITS, "Unit");
}

function setText(header: Header, key: "title" | "synopsis", value: string): { ok: true } {
  header[key] = value;
  return { ok: true };
}

function writeChoice(
  header: Header,
  key: "status" | "unit",
  value: string,
  allowed: readonly string[],
  label: string,
): AppliedFrontmatter | { ok: true } {
  if (!allowed.includes(value)) return { ok: false, message: `${label} "${value}" is not one of ${allowed.join(", ")}.` };
  if (key === "status") header.status = value as Status;
  else header.unit = value as Unit;
  return { ok: true };
}

function writeRole(header: Header, value: string): AppliedFrontmatter | { ok: true } {
  if (value !== "front" && value !== "body") return { ok: false, message: `Role "${value}" is not front or body.` };
  header.role = value as Role;
  return { ok: true };
}
