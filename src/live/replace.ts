export type TextEdit = {
  search: string;
  replace: string;
  regex: boolean;
  replaceAll: boolean;
};

export type ParsedEdit = { ok: true; edit: TextEdit } | { ok: false; message: string };

export type Replaced = { ok: true; body: string } | { ok: false; message: string };

/** One search-and-replace. `replace_all` defaults to the first match only. */
export function parseEdit(item: unknown): ParsedEdit {
  const record = editRecord(item);
  if (!record) return { ok: false, message: "Each edit needs a search string and a replace string." };
  const flag = replaceAllFlag(record);
  if (!flag.ok) return flag;
  return { ok: true, edit: textEdit(record, flag.all) };
}

export function replaceEdit(body: string, edit: TextEdit): Replaced {
  if (!edit.search) return { ok: false, message: "An edit needs text to find." };
  if (edit.regex) return replaceRegex(body, edit);
  return replaceLiteral(body, edit);
}

function editRecord(item: unknown): Record<string, unknown> | null {
  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;
  if (typeof record.search !== "string" || typeof record.replace !== "string") return null;
  return record;
}

function replaceAllFlag(record: Record<string, unknown>): { ok: true; all: boolean } | { ok: false; message: string } {
  if (record.replace_all === undefined) return { ok: true, all: false };
  if (typeof record.replace_all !== "boolean") return { ok: false, message: "replace_all must be true or false." };
  return { ok: true, all: record.replace_all === true };
}

function textEdit(record: Record<string, unknown>, replaceAll: boolean): TextEdit {
  return {
    search: record.search as string,
    replace: record.replace as string,
    regex: record.regex === true,
    replaceAll,
  };
}

function replaceLiteral(body: string, edit: TextEdit): Replaced {
  if (!edit.replaceAll) return replaceFirstLiteral(body, edit.search, edit.replace);
  return replaceEveryLiteral(body, edit.search, edit.replace);
}

function replaceFirstLiteral(body: string, search: string, replace: string): Replaced {
  const index = body.indexOf(search);
  if (index < 0) return missed(search);
  return { ok: true, body: splice(body, index, search.length, replace) };
}

function replaceEveryLiteral(body: string, search: string, replace: string): Replaced {
  const next = literalParts(body, search, replace);
  if (next === null) return missed(search);
  return { ok: true, body: next };
}

/** Left to right, each match ending where the next search starts. Overlap is not a second match. */
function literalParts(body: string, search: string, replace: string): string | null {
  let cursor = 0;
  let next = "";
  let found = false;
  let index = body.indexOf(search, cursor);
  while (index >= 0) {
    found = true;
    next += body.slice(cursor, index) + replace;
    cursor = index + search.length;
    index = body.indexOf(search, cursor);
  }
  if (!found) return null;
  return next + body.slice(cursor);
}

function replaceRegex(body: string, edit: TextEdit): Replaced {
  const compiled = compile(edit);
  if (!compiled.ok) return compiled;
  if (!edit.replaceAll) return replaceFirstRegex(body, compiled.pattern, edit.replace, edit.search);
  return replaceEveryRegex(body, compiled.pattern, edit.replace, edit.search);
}

function compile(edit: TextEdit): { ok: true; pattern: RegExp } | { ok: false; message: string } {
  try {
    return { ok: true, pattern: new RegExp(edit.search, edit.replaceAll ? "g" : "") };
  } catch (error) {
    return { ok: false, message: `The pattern is not a regular expression. ${String(error)}` };
  }
}

function replaceFirstRegex(body: string, pattern: RegExp, replace: string, search: string): Replaced {
  const found = pattern.exec(body);
  if (!found) return missed(search);
  return { ok: true, body: splice(body, found.index, found[0].length, replace) };
}

/**
 * The same match positions as a global replace.
 * The replacement is inserted as text, so `$&` stays `$&`.
 * A zero-length match is inserted, then the search moves one character ahead.
 */
function replaceEveryRegex(body: string, pattern: RegExp, replace: string, search: string): Replaced {
  const next = regexParts(body, pattern, replace);
  if (next === null) return missed(search);
  return { ok: true, body: next };
}

function regexParts(body: string, pattern: RegExp, replace: string): string | null {
  let cursor = 0;
  let next = "";
  let found = false;
  let match = pattern.exec(body);
  while (match) {
    found = true;
    next += body.slice(cursor, match.index) + replace;
    cursor = match.index + match[0].length;
    if (match[0].length === 0) pattern.lastIndex = match.index + 1;
    match = pattern.exec(body);
  }
  if (!found) return null;
  return next + body.slice(cursor);
}

function splice(body: string, index: number, length: number, replace: string): string {
  return body.slice(0, index) + replace + body.slice(index + length);
}

function missed(search: string): Replaced {
  return { ok: false, message: `No match for ${search}.` };
}
