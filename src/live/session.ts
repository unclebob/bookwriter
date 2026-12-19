import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { TRASH_ID, loadBook, type Fs } from "../internals/book";
import {
  effectiveUnit,
  filePath,
  findNode,
  serializeSection,
  serializeTitle,
  walk,
  wordCount,
  type Header,
  type TreeNode,
} from "../internals/model";
import { joinPath } from "../internals/path";
import { bodyPlace } from "../internals/place";
import { replaceState, writeChange } from "./edit";
import { applyFrontmatter, copyHeader, sameHeader } from "./frontmatter";
import { contentHash } from "./hash";
import { replaceHeader, type HeaderSnapshot } from "./headerHistory";
import { memoryFs } from "./memory";
import { parseEdit, replaceEdit, type TextEdit } from "./replace";

/**
 * The live manuscript is the open book plus the editor buffers.
 * A section's hash is the SHA-256 of its canonical frontmatter and body.
 * read_node returns that hash. edit_node sends it back as expected_hash.
 * An edit lands only when that hash is still the one the caller read.
 * A frontmatter map changes named fields and leaves the rest, so their canonical lines stay.
 * A text edit replaces the first match unless replace_all is set.
 */

export type LiveHost = {
  root: string;
  title: string;
  nodes: TreeNode[];
  openId: string | null;
  editing: boolean;
  /** The node whose body is in `view`, even when the reading view is what's on screen. */
  editorId?: string | null;
  view: EditorView | null;
  dirty: Set<string>;
  parkedState(id: string): EditorState | null;
  setParkedState(id: string, state: EditorState): void;
  fs: Fs;
  onEdited(id: string): void;
  now(): string;
  /** Write dirty buffers to disk. Absent when the window cannot save. */
  save?(nodeId: string | null): Promise<SaveReport>;
};

export type SaveReport = {
  saved: string[];
  dirty: boolean;
};

export type ToolFailure = {
  ok: false;
  error: { code: string; message: string; hash?: string; warnings?: string[] };
};

export type ToolSuccess = { ok: true; result: unknown };

export type ToolResult = ToolSuccess | ToolFailure;

type Request = { method: string; params: Record<string, unknown> };

const SEARCH_CAP = 100;

export async function answer(host: LiveHost, raw: unknown): Promise<ToolResult> {
  const parsed = parseRequest(raw);
  if (!parsed.ok) return parsed;
  return dispatch(host, parsed.request);
}

export function listNodes(host: LiveHost): unknown[] {
  const nodes: unknown[] = [];
  walk(host.nodes, (node, ancestors) => {
    if (!listed(node, ancestors)) return;
    nodes.push(nodeSummary(host, node));
  });
  return nodes;
}

function dispatch(host: LiveHost, request: Request): Promise<ToolResult> {
  if (request.method === "list_nodes") return Promise.resolve({ ok: true, result: { nodes: listNodes(host) } });
  if (request.method === "get_place") return Promise.resolve({ ok: true, result: getPlace(host) });
  if (request.method === "read_node") return Promise.resolve(readNode(host, request.params));
  if (request.method === "search_book") return Promise.resolve(searchBook(host, request.params));
  if (request.method === "edit_node") return editNode(host, request.params);
  if (request.method === "archive_node") return archiveNode(host, request.params);
  if (request.method === "save") return saveNodes(host, request.params);
  return Promise.resolve(failure("bad_request", `Unknown method ${request.method}.`));
}

function listed(node: TreeNode, ancestors: TreeNode[]): boolean {
  if (node.header.id === TRASH_ID) return false;
  return !ancestors.some((ancestor) => ancestor.header.id === TRASH_ID);
}

function nodeSummary(host: LiveHost, node: TreeNode): unknown {
  return {
    node_id: node.header.id,
    file_path: relativePath(host.root, filePath(node)),
    title: node.header.title,
    role: node.header.role,
    unit: effectiveUnit(node),
    status: node.header.status,
    word_count: liveCount(host, node),
  };
}

function liveCount(host: LiveHost, node: TreeNode): number {
  const nested = node.children.reduce((sum, child) => sum + liveCount(host, child), 0);
  return wordCount(bodyOf(host, node)) + nested;
}

function getPlace(host: LiveHost): unknown {
  if (!showingBody(host)) return idlePlace(host);
  return bodyReport(host, host.view!);
}

function showingBody(host: LiveHost): boolean {
  return host.editing && host.openId !== null && host.view !== null;
}

function idlePlace(host: LiveHost): unknown {
  if (!host.openId) return { open: true, kind: "manuscript", dirty: false };
  return {
    open: true,
    kind: "reading",
    node_id: host.openId,
    file_path: pathOf(host, host.openId),
    dirty: host.dirty.has(host.openId),
  };
}

function bodyReport(host: LiveHost, view: EditorView): unknown {
  const node = findNode(host.nodes, host.openId!);
  if (!node) return { open: true, kind: "manuscript", dirty: false };
  const body = view.state.doc.toString();
  const main = view.state.selection.main;
  const place = bodyPlace(relativePath(host.root, filePath(node.node)), node.node.header.id, body, main.anchor, main.head);
  const line = lineAt(body, main.head);
  const around = sentencesAround(body, main.head);
  return {
    open: true,
    kind: "body",
    node_id: node.node.header.id,
    file_path: place.file,
    dirty: isDirty(host, node.node),
    selection: place.selection,
    line: line.line,
    line_text: line.text,
    paragraph: paragraphAt(body, main.head),
    before: around.before,
    after: around.after,
  };
}

function readNode(host: LiveHost, params: Record<string, unknown>): ToolResult {
  const id = stringField(params, "node_id");
  if (!id) return failure("bad_request", "read_node needs a node_id.");
  const found = findNode(host.nodes, id);
  if (!found) return missing(id);
  const body = bodyOf(host, found.node);
  const text = serializeSection(found.node.header, body);
  return {
    ok: true,
    result: {
      node_id: id,
      file_path: relativePath(host.root, filePath(found.node)),
      header: { ...found.node.header },
      body,
      hash: contentHash(text),
      dirty: isDirty(host, found.node),
    },
  };
}

function searchBook(host: LiveHost, params: Record<string, unknown>): ToolResult {
  const query = stringField(params, "query");
  if (!query) return failure("bad_request", "search_book needs a query.");
  const scope = optionalString(params, "scope");
  if (scope !== null && scope !== "" && findNode(host.nodes, scope) === null) return missing(scope);
  return finishSearch(collectHits(host, query, params.regex === true, scope));
}

function finishSearch(found: { ok: true; hits: unknown[] } | ToolFailure): ToolResult {
  if (!found.ok) return found;
  return { ok: true, result: { hits: found.hits } };
}

function collectHits(host: LiveHost, query: string, regex: boolean, scope: string | null): { ok: true; hits: unknown[] } | ToolFailure {
  const hits: unknown[] = [];
  let failed: ToolFailure | null = null;
  walk(host.nodes, (node, ancestors) => {
    if (failed || !inScope(node, ancestors, scope)) return;
    const taken = takeHits(host, node, query, regex, hits);
    if (taken !== null) failed = taken;
  });
  if (failed) return failed;
  return { ok: true, hits };
}

function takeHits(host: LiveHost, node: TreeNode, query: string, regex: boolean, hits: unknown[]): ToolFailure | null {
  const found = matchesIn(bodyOf(host, node), query, regex);
  if (!found.ok) return found;
  for (const hit of found.hits) pushHit(hits, node, host, hit);
  return null;
}

function pushHit(hits: unknown[], node: TreeNode, host: LiveHost, hit: { line: number; snippet: string }): void {
  hits.push({
    node_id: node.header.id,
    file_path: relativePath(host.root, filePath(node)),
    line: hit.line,
    snippet: hit.snippet,
  });
}

function inScope(node: TreeNode, ancestors: TreeNode[], scope: string | null): boolean {
  if (scope) return node.header.id === scope;
  return listed(node, ancestors);
}

type ReadyEdit = {
  ok: true;
  node: TreeNode;
  expected: string;
  header: Header;
  body: string;
  reason: string;
};

async function editNode(host: LiveHost, params: Record<string, unknown>): Promise<ToolResult> {
  const ready = prepareEdit(host, params);
  if (!ready.ok) return ready;
  const warnings = await review(host, ready.node, ready.header, ready.body);
  const latest = sectionHash(ready.node.header, bodyOf(host, ready.node));
  if (latest !== ready.expected) return conflict(latest);
  if (warnings.length > 0) return invalid(warnings);
  return landEdit(host, ready);
}

function prepareEdit(host: LiveHost, params: Record<string, unknown>): ReadyEdit | ToolFailure {
  const id = stringField(params, "node_id");
  const expected = stringField(params, "expected_hash");
  if (!id || !expected) return failure("bad_request", "edit_node needs a node_id and an expected_hash.");
  const found = findNode(host.nodes, id);
  if (!found) return missing(id);
  const planned = planChange(found.node.header, bodyOf(host, found.node), params);
  if (!planned.ok) return planned;
  const current = sectionHash(found.node.header, bodyOf(host, found.node));
  if (current !== expected) return conflict(current);
  return {
    ok: true,
    node: found.node,
    expected,
    header: planned.header,
    body: planned.body,
    reason: statedReason(params),
  };
}

function landEdit(host: LiveHost, ready: ReadyEdit): ToolResult {
  if (commitChange(host, ready.node, ready.header, ready.body)) host.onEdited(ready.node.header.id);
  return {
    ok: true,
    result: {
      node_id: ready.node.header.id,
      hash: sectionHash(ready.node.header, bodyOf(host, ready.node)),
      reason: ready.reason,
    },
  };
}

function planChange(
  header: Header,
  body: string,
  params: Record<string, unknown>,
): { ok: true; header: Header; body: string } | ToolFailure {
  const shape = editShape(params);
  if (!shape.ok) return shape;
  const front = shapedHeader(header, params.frontmatter, shape.front);
  if (!front.ok) return front;
  if (shape.body) return { ok: true, header: front.header, body: params.body as string };
  if (!shape.edits) return { ok: true, header: front.header, body };
  return editedBody(front.header, body, params.edits);
}

function editShape(
  params: Record<string, unknown>,
): { ok: true; body: boolean; edits: boolean; front: boolean } | ToolFailure {
  const body = typeof params.body === "string";
  const edits = params.edits !== undefined;
  const front = params.frontmatter !== undefined;
  if (body && edits) return failure("bad_request", "edit_node takes a body or a list of edits.");
  if (!body && !edits && !front) return failure("bad_request", "edit_node takes a body, a list of edits, or frontmatter.");
  return { ok: true, body, edits, front };
}

function shapedHeader(header: Header, raw: unknown, present: boolean): { ok: true; header: Header } | ToolFailure {
  if (!present) return { ok: true, header };
  const applied = applyFrontmatter(header, raw);
  if (!applied.ok) return failure("bad_request", applied.message);
  return applied;
}

function editedBody(header: Header, body: string, raw: unknown): { ok: true; header: Header; body: string } | ToolFailure {
  const edited = applyEdits(body, raw);
  if (!edited.ok) return edited;
  return { ok: true, header, body: edited.body };
}

function applyEdits(body: string, raw: unknown): { ok: true; body: string } | ToolFailure {
  const edits = parseEditList(raw);
  if (!edits.ok) return failure("bad_request", edits.message);
  return runEdits(body, edits.edits);
}

function parseEditList(raw: unknown): { ok: true; edits: TextEdit[] } | { ok: false; message: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, message: "edits must be a non-empty list." };
  const edits: TextEdit[] = [];
  for (const item of raw) {
    const parsed = parseEdit(item);
    if (!parsed.ok) return parsed;
    edits.push(parsed.edit);
  }
  return { ok: true, edits };
}

function runEdits(body: string, edits: TextEdit[]): { ok: true; body: string } | ToolFailure {
  let next = body;
  for (const edit of edits) {
    const replaced = replaceEdit(next, edit);
    if (!replaced.ok) return failure("bad_request", replaced.message);
    next = replaced.body;
  }
  return { ok: true, body: next };
}

async function review(host: LiveHost, node: TreeNode, header: Header, body: string): Promise<string[]> {
  const files = storedBook(host);
  files.set(filePath(node), serializeSection(header, body));
  const loaded = await loadBook(memoryFs(files), host.root, { write: false });
  return loaded.warnings;
}

function storedBook(host: LiveHost): Map<string, string> {
  const files = new Map<string, string>();
  files.set(joinPath(host.root, "book.yaml"), serializeTitle(host.title));
  walk(host.nodes, (current) => {
    files.set(filePath(current), serializeSection(current.header, current.body));
  });
  return files;
}

function commitChange(host: LiveHost, node: TreeNode, header: Header, body: string): boolean {
  const snapshot = headerSnapshot(node, header);
  if (!snapshot && body === bodyOf(host, node)) return false;
  writeNode(host, node, body, snapshot);
  if (snapshot) node.header = copyHeader(snapshot.after);
  refreshParked(host, node, snapshot);
  host.dirty.add(node.header.id);
  return true;
}

function headerSnapshot(node: TreeNode, header: Header): HeaderSnapshot | null {
  const before = copyHeader(node.header);
  const after = copyHeader(header);
  if (sameHeader(before, after)) return null;
  return { id: node.header.id, before, after };
}

function writeNode(host: LiveHost, node: TreeNode, body: string, snapshot: HeaderSnapshot | null): void {
  if (!editingThis(host, node)) {
    node.body = body;
    return;
  }
  dispatchBody(host.view!, body, snapshot);
  node.body = host.view!.state.doc.toString();
}

function refreshParked(host: LiveHost, node: TreeNode, snapshot: HeaderSnapshot | null): void {
  const parked = host.parkedState(node.header.id);
  if (!parked || parked === host.view?.state) return;
  host.setParkedState(node.header.id, replaceBody(parked, node.body, snapshot));
}

function dispatchBody(view: EditorView, next: string, snapshot: HeaderSnapshot | null): void {
  writeChange(view, next, true, snapshot ? replaceHeader.of(snapshot) : undefined);
}

function replaceBody(state: EditorState, next: string, snapshot: HeaderSnapshot | null): EditorState {
  return replaceState(state, next, snapshot ? replaceHeader.of(snapshot) : undefined);
}

async function saveNodes(host: LiveHost, params: Record<string, unknown>): Promise<ToolResult> {
  if (!host.save) return failure("closed", "Bookwriter cannot save this book.");
  const id = saveTarget(params);
  if (!id.ok) return id;
  if (id.nodeId && !findNode(host.nodes, id.nodeId)) return missing(id.nodeId);
  return { ok: true, result: await host.save(id.nodeId) };
}

function saveTarget(params: Record<string, unknown>): { ok: true; nodeId: string | null } | ToolFailure {
  if (params.node_id === undefined) return { ok: true, nodeId: null };
  const id = stringField(params, "node_id");
  if (!id) return failure("bad_request", "save needs a node_id when one is given.");
  return { ok: true, nodeId: id };
}

async function archiveNode(host: LiveHost, params: Record<string, unknown>): Promise<ToolResult> {
  const id = stringField(params, "node_id");
  const label = stringField(params, "label");
  if (!id || !label || !label.trim()) return failure("bad_request", "archive_node needs a node_id and a label.");
  const found = findNode(host.nodes, id);
  if (!found) return missing(id);
  const text = await snapshotText(host, found.node);
  const hash = contentHash(text);
  const relative = await writeSnapshot(host, found.node, label, text, hash);
  return { ok: true, result: { node_id: id, file_path: relative, hash, label } };
}

async function snapshotText(host: LiveHost, node: TreeNode): Promise<string> {
  if (usesLive(host, node)) return serializeSection(node.header, bodyOf(host, node));
  try {
    return await host.fs.readText(filePath(node));
  } catch {
    return serializeSection(node.header, node.body);
  }
}

function usesLive(host: LiveHost, node: TreeNode): boolean {
  if (host.dirty.has(node.header.id)) return true;
  if (host.parkedState(node.header.id) !== null) return true;
  if (!editingThis(host, node)) return false;
  return bodyOf(host, node) !== node.body;
}

async function writeSnapshot(host: LiveHost, node: TreeNode, label: string, text: string, hash: string): Promise<string> {
  const dir = joinPath(host.root, ".bookwriter", "archive");
  await host.fs.mkdir(dir);
  const base = `${stamp(host.now())}-${fileToken(node.header.id)}-${fileToken(label)}`;
  const path = await unusedPath(host.fs, dir, base, ".md");
  await host.fs.writeText(path, text);
  await host.fs.writeText(path.replace(/\.md$/, ".json"), archiveMeta(host, node, label, hash));
  return relativePath(host.root, path);
}

function archiveMeta(host: LiveHost, node: TreeNode, label: string, hash: string): string {
  return JSON.stringify(
    {
      nodeId: node.header.id,
      label,
      filePath: relativePath(host.root, filePath(node)),
      hash,
      archivedAt: host.now(),
      bookRoot: host.root,
    },
    null,
    2,
  );
}

async function unusedPath(fs: Fs, dir: string, base: string, ext: string): Promise<string> {
  let path = joinPath(dir, `${base}${ext}`);
  let suffix = 2;
  while (await exists(fs, path)) {
    path = joinPath(dir, `${base}-${suffix}${ext}`);
    suffix += 1;
  }
  return path;
}

async function exists(fs: Fs, path: string): Promise<boolean> {
  try {
    await fs.readText(path);
    return true;
  } catch {
    return false;
  }
}

function bodyOf(host: LiveHost, node: TreeNode): string {
  if (editingThis(host, node)) return host.view!.state.doc.toString();
  const parked = host.parkedState(node.header.id);
  if (parked) return parked.doc.toString();
  return node.body;
}

function editingThis(host: LiveHost, node: TreeNode): boolean {
  if (!host.view) return false;
  if (host.editorId != null) return host.editorId === node.header.id;
  return host.editing && host.openId === node.header.id;
}

function isDirty(host: LiveHost, node: TreeNode): boolean {
  if (host.dirty.has(node.header.id)) return true;
  return bodyOf(host, node) !== node.body;
}

function sectionHash(header: Header, body: string): string {
  return contentHash(serializeSection(header, body));
}

function pathOf(host: LiveHost, id: string): string | null {
  const found = findNode(host.nodes, id);
  if (!found) return null;
  return relativePath(host.root, filePath(found.node));
}

export function relativePath(root: string, path: string): string {
  const prefix = root.endsWith("/") ? root : `${root}/`;
  if (!path.startsWith(prefix)) return path;
  return path.slice(prefix.length);
}

type Line = { line: number; text: string };

function lineAt(body: string, head: number): Line {
  const capped = Math.max(0, Math.min(head, body.length));
  const start = body.lastIndexOf("\n", capped - 1) + 1;
  const breakAt = body.indexOf("\n", capped);
  const end = breakAt === -1 ? body.length : breakAt;
  return { line: body.slice(0, start).split("\n").length, text: body.slice(start, end) };
}

function paragraphAt(body: string, head: number): string {
  const capped = Math.max(0, Math.min(head, body.length));
  let start = 0;
  for (let index = 0; index !== body.length; index += 1) {
    const next = blankLine(body, index);
    if (next === null) continue;
    if (capped <= index) return body.slice(start, index);
    start = next;
    index = next - 1;
  }
  return body.slice(start);
}

function blankLine(body: string, index: number): number | null {
  if (body[index] !== "\n") return null;
  let cursor = index + 1;
  while (cursor !== body.length && (body[cursor] === " " || body[cursor] === "\t")) cursor += 1;
  if (body[cursor] !== "\n") return null;
  return cursor + 1;
}

type Span = { start: number; end: number; text: string };

function sentencesAround(body: string, head: number): { before: string; after: string } {
  const spans = sentenceSpans(body);
  const capped = Math.max(0, Math.min(head, body.length));
  const index = spans.findIndex((span) => capped < span.end);
  const at = index === -1 ? spans.length : index;
  const inside = at < spans.length && capped > spans[at].start;
  if (inside) return { before: spanText(spans[at - 1]), after: spanText(spans[at + 1]) };
  return { before: spanText(spans[at - 1]), after: spanText(spans[at]) };
}

function spanText(span: Span | undefined): string {
  if (span === undefined) return "";
  return span.text;
}

function sentenceSpans(body: string): Span[] {
  const spans: Span[] = [];
  let start = 0;
  for (let index = 0; index !== body.length; index += 1) {
    if (!endsSentence(body[index])) continue;
    const end = skipSpace(body, index + 1);
    pushSpan(spans, body, start, end);
    start = end;
    index = end - 1;
  }
  pushSpan(spans, body, start, body.length);
  return spans;
}

function endsSentence(char: string | undefined): boolean {
  return char === "." || char === "!" || char === "?";
}

function skipSpace(body: string, index: number): number {
  let cursor = index;
  while (cursor !== body.length && (body[cursor] === " " || body[cursor] === "\n")) cursor += 1;
  return cursor;
}

function pushSpan(spans: Span[], body: string, start: number, end: number): void {
  const text = body.slice(start, end).trim();
  if (!text) return;
  spans.push({ start, end, text });
}

type Hit = { line: number; snippet: string };

function matchesIn(body: string, query: string, regex: boolean): { ok: true; hits: Hit[] } | ToolFailure {
  const ranges = regex ? regexRanges(body, query) : literalRanges(body, query);
  if (!ranges.ok) return ranges;
  return { ok: true, hits: ranges.ranges.map((range) => snippetAt(body, range.from)) };
}

function snippetAt(body: string, index: number): Hit {
  const line = lineAt(body, index);
  return { line: line.line, snippet: line.text.trim() };
}

function literalRanges(body: string, query: string): { ok: true; ranges: Array<{ from: number }> } {
  const ranges: Array<{ from: number }> = [];
  let from = 0;
  while (ranges.length < SEARCH_CAP) {
    const index = body.indexOf(query, from);
    if (index < 0) break;
    ranges.push({ from: index });
    from = index + query.length;
  }
  return { ok: true, ranges };
}

function regexRanges(body: string, query: string): { ok: true; ranges: Array<{ from: number }> } | ToolFailure {
  let pattern: RegExp;
  try {
    pattern = new RegExp(query, "g");
  } catch (error) {
    return failure("bad_request", `The pattern is not a regular expression. ${String(error)}`);
  }
  const ranges: Array<{ from: number }> = [];
  let match = pattern.exec(body);
  while (match && ranges.length < SEARCH_CAP) {
    if (match[0].length === 0) pattern.lastIndex += 1;
    else ranges.push({ from: match.index });
    match = pattern.exec(body);
  }
  return { ok: true, ranges };
}

function parseRequest(raw: unknown): { ok: true; request: Request } | ToolFailure {
  if (!raw || typeof raw !== "object") return failure("bad_request", "The bridge request is not an object.");
  const record = raw as Record<string, unknown>;
  if (typeof record.method !== "string" || !record.method) return failure("bad_request", "The bridge request has no method.");
  const params = record.params === undefined ? {} : record.params;
  if (!params || typeof params !== "object" || Array.isArray(params)) return failure("bad_request", "The bridge params are not an object.");
  return { ok: true, request: { method: record.method, params: params as Record<string, unknown> } };
}

function stringField(params: Record<string, unknown>, key: string): string | null {
  const value = params[key];
  if (typeof value !== "string") return null;
  return value;
}

function optionalString(params: Record<string, unknown>, key: string): string | null {
  if (params[key] === undefined) return null;
  return stringField(params, key);
}

function statedReason(params: Record<string, unknown>): string {
  const reason = optionalString(params, "reason");
  if (reason === null) return "";
  return reason;
}

function missing(id: string): ToolFailure {
  return failure("not_found", `No section has id ${id}.`);
}

function conflict(hash: string): ToolFailure {
  return failure("conflict", "The section changed since it was read.", hash);
}

function invalid(warnings: string[]): ToolFailure {
  return {
    ok: false,
    error: {
      code: "invalid",
      message: `The edit would leave the book with warnings: ${warnings.join(" ")}`,
      warnings,
    },
  };
}

function failure(code: string, message: string, hash?: string): ToolFailure {
  const error: ToolFailure["error"] = { code, message };
  if (hash !== undefined) error.hash = hash;
  return { ok: false, error };
}

function stamp(iso: string): string {
  return iso.replace(/[-:]/g, "").replace(/\.\d+/, "");
}

function fileToken(value: string): string {
  const token = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return token || "snapshot";
}
