// @vitest-environment happy-dom
import { history, redo, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Fs } from "../internals/book";
import { serializeSection, type Header, type TreeNode } from "../internals/model";
import { nodeFs } from "../nodeFs";
import { contentHash } from "./hash";
import { headerHistory } from "./headerHistory";
import { parkedStateIn, writeParkedState, type ParkedFrame } from "./host";
import { answer, type LiveHost, type ToolResult } from "./session";

const header: Header = {
  id: "inward",
  title: "Inward",
  synopsis: "Dependencies point inward.",
  status: "draft",
  role: "body",
  unit: "text",
};

function node(root: string, body: string, id = "inward", prefix = "010"): TreeNode {
  return {
    kind: "section",
    header: { ...header, id, title: id === "inward" ? header.title : id },
    body,
    prefix,
    slug: id,
    dir: `${root}/manuscript`,
    entryName: `${prefix}-${id}.md`,
    children: [],
  };
}

function viewOf(
  doc: string,
  anchor: number,
  head = anchor,
  onHeader?: (id: string, header: Header) => void,
): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const extensions = onHeader ? [history(), headerHistory(onHeader)] : [history()];
  return new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.range(anchor, head),
      extensions,
    }),
  });
}

function hostFor(options: {
  root?: string;
  nodes: TreeNode[];
  view?: EditorView | null;
  openId?: string | null;
  editorId?: string | null;
  editing?: boolean;
  dirty?: string[];
  parked?: Map<string, EditorState>;
  fs?: Fs;
  now?: string;
  save?: LiveHost["save"];
}): { host: LiveHost; edited: string[]; parked: Map<string, EditorState>; saved: Array<string | null> } {
  const parked = options.parked ?? new Map<string, EditorState>();
  const edited: string[] = [];
  const saved: Array<string | null> = [];
  const host: LiveHost = {
    root: options.root ?? "/books/trial",
    title: "Trial",
    nodes: options.nodes,
    openId: options.openId === undefined ? "inward" : options.openId,
    editorId: options.editorId,
    editing: options.editing ?? true,
    view: options.view === undefined ? null : options.view,
    dirty: new Set(options.dirty ?? []),
    parkedState: (id) => parked.get(id) ?? null,
    setParkedState: (id, state) => {
      parked.set(id, state);
    },
    fs: options.fs ?? rejectingFs(),
    onEdited: (id) => edited.push(id),
    now: () => options.now ?? "2026-12-13T14:25:07.123Z",
    save: "save" in options ? options.save : async (nodeId) => {
      saved.push(nodeId);
      const ids = nodeId ? [nodeId] : [...host.dirty];
      for (const id of ids) host.dirty.delete(id);
      return { saved: ids, dirty: host.dirty.size > 0 };
    },
  };
  return { host, edited, parked, saved };
}

function rejectingFs(): Fs {
  const fail = (path: string) => Promise.reject(new Error(`unexpected write ${path}`));
  return {
    readText: () => Promise.reject(new Error("missing")),
    readBytes: () => Promise.reject(new Error("missing")),
    stat: () => Promise.reject(new Error("missing")),
    writeText: fail,
    readDir: () => Promise.reject(new Error("missing")),
    rename: fail,
    moveFile: fail,
    canonicalize: (path) => Promise.resolve(path),
    mkdir: fail,
    remove: fail,
  };
}

function ok<T>(result: ToolResult): T {
  expect(result.ok, JSON.stringify(result)).toBe(true);
  return (result as { ok: true; result: T }).result;
}

function hashOf(body: string, nodeHeader: Header = header): string {
  return contentHash(serializeSection(nodeHeader, body));
}

async function placeAt(body: string, head: number) {
  const view = viewOf(body, head);
  const section = node("/books/trial", body);
  const { host } = hostFor({ nodes: [section], view });
  return ok<{
    line: number;
    line_text: string;
    paragraph: string;
    before: string;
    after: string;
    open: boolean;
    dirty: boolean;
    kind: string;
  }>(await answer(host, { method: "get_place" }));
}

function messageOf(result: ToolResult): string {
  return result.ok ? "" : result.error.message;
}

describe("live manuscript edges", () => {
  it("reports the line and paragraph a caret is standing on", async () => {
    expect(await placeAt("ab\ncd", 0)).toMatchObject({ line: 1, line_text: "ab", paragraph: "ab\ncd" });
    expect(await placeAt("ab\ncd", 2)).toMatchObject({ line: 1, line_text: "ab" });
    expect(await placeAt("ab\ncd", 3)).toMatchObject({ line: 2, line_text: "cd" });
    expect(await placeAt("\nab", 0)).toMatchObject({ line: 2, line_text: "" });
    expect(await placeAt("\nSecond", 1)).toMatchObject({ line: 2, line_text: "Second" });
    expect(await placeAt("\n\nB", 0)).toMatchObject({ paragraph: "" });
    expect(await placeAt("\n\nB", 2)).toMatchObject({ paragraph: "B" });
    expect(await placeAt("A\n\nB", 1)).toMatchObject({ paragraph: "A" });
    expect(await placeAt("A\n\nB", 3)).toMatchObject({ paragraph: "B" });
    expect(await placeAt("A\n\n\n\nB", 5)).toMatchObject({ paragraph: "B" });
    expect(await placeAt("A\n \nB", 4)).toMatchObject({ paragraph: "B" });
    expect(await placeAt("A\n\t\nB", 4)).toMatchObject({ paragraph: "B" });
  });

  it("names the sentences on either side of the caret", async () => {
    expect(await placeAt("One. Two.", 0)).toMatchObject({ before: "", after: "One." });
    expect(await placeAt("One. Two.", 5)).toMatchObject({ before: "One.", after: "Two." });
    expect(await placeAt("One. Two.", 9)).toMatchObject({ before: "Two.", after: "" });
    expect(await placeAt("One.\nTwo.", 5)).toMatchObject({ before: "One.", after: "Two." });
    expect(await placeAt("Go! Now.", 4)).toMatchObject({ before: "Go!", after: "Now." });
    expect(await placeAt("Why? Now.", 5)).toMatchObject({ before: "Why?", after: "Now." });
    expect(await placeAt("Wow!! Next.", 6)).toMatchObject({ before: "!", after: "Next." });
    expect(await placeAt(". Hi.", 2)).toMatchObject({ before: ".", after: "Hi." });
  });

  it("stops a search at one hundred hits and keeps a match at the first character", async () => {
    const root = "/books/trial";
    const section = node(root, "a ".repeat(120));
    const { host } = hostFor({ nodes: [section], view: null, openId: null, editing: false });
    const capped = ok<{ hits: unknown[] }>(await answer(host, { method: "search_book", params: { query: "a" } }));
    expect(capped.hits).toHaveLength(100);
    const regex = ok<{ hits: unknown[] }>(
      await answer(host, { method: "search_book", params: { query: "a", regex: true } }),
    );
    expect(regex.hits).toHaveLength(100);
    const first = node(root, "ab");
    const leading = hostFor({ nodes: [first], view: null, openId: null, editing: false });
    const found = ok<{ hits: Array<{ snippet: string }> }>(
      await answer(leading.host, { method: "search_book", params: { query: "a" } }),
    );
    expect(found.hits).toEqual([{ node_id: "inward", file_path: "manuscript/010-inward.md", line: 1, snippet: "ab" }]);
    const overlapped = node(root, "aaa");
    const overlap = hostFor({ nodes: [overlapped], view: null, openId: null, editing: false });
    const pairs = ok<{ hits: unknown[] }>(await answer(overlap.host, { method: "search_book", params: { query: "aa" } }));
    expect(pairs.hits).toHaveLength(1);
    const empties = node(root, "bbb");
    const emptyHost = hostFor({ nodes: [empties], view: null, openId: null, editing: false });
    const blanks = ok<{ hits: unknown[] }>(
      await answer(emptyHost.host, { method: "search_book", params: { query: "a*", regex: true } }),
    );
    expect(blanks.hits).toHaveLength(0);
    const open = ok<{ hits: unknown[] }>(await answer(host, { method: "search_book", params: { query: "a", scope: "" } }));
    expect(open.hits).toHaveLength(100);
  });

  it("rejects each malformed bridge request for its own reason", async () => {
    const section = node("/books/trial", "alpha beta gamma");
    const { host } = hostFor({ nodes: [section], view: null, openId: null, editing: false });
    expect(messageOf(await answer(host, 1))).toContain("not an object");
    expect(messageOf(await answer(host, null))).toContain("not an object");
    expect(messageOf(await answer(host, { method: 1, params: {} }))).toContain("no method");
    expect(messageOf(await answer(host, { method: "", params: {} }))).toContain("no method");
    expect(messageOf(await answer(host, { method: "list_nodes", params: null }))).toContain("not an object");
    expect(messageOf(await answer(host, { method: "list_nodes", params: [] }))).toContain("not an object");
    const hash = hashOf(section.body);
    expect(messageOf(await answer(host, { method: "edit_node", params: { expected_hash: hash, body: "x" } }))).toContain("node_id");
    expect(messageOf(await answer(host, { method: "edit_node", params: { node_id: "inward", body: "x" } }))).toContain("expected_hash");
    expect(messageOf(await answer(host, { method: "edit_node", params: { node_id: "inward", expected_hash: hash, edits: [] } }))).toContain("non-empty");
    expect(messageOf(await answer(host, { method: "edit_node", params: { node_id: "inward", expected_hash: hash, edits: "ab" } }))).toContain("non-empty");
    expect(
      messageOf(
        await answer(host, { method: "edit_node", params: { node_id: "inward", expected_hash: hash, edits: [{ search: "beta" }] } }),
      ),
    ).toContain("replace");
    expect(
      messageOf(await answer(host, { method: "edit_node", params: { node_id: "inward", expected_hash: hash, edits: [null] } })),
    ).toContain("search");
    expect(section.body).toBe("alpha beta gamma");
    const replaced = ok<{ reason: string }>(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "inward", expected_hash: hash, edits: [{ search: "beta", replace: "verse" }], reason: "" },
      }),
    );
    expect(section.body).toBe("alpha verse gamma");
    expect(replaced.reason).toBe("");
    expect(messageOf(await answer(host, { method: "archive_node", params: { label: "keep" } }))).toContain("node_id");
    expect(messageOf(await answer(host, { method: "archive_node", params: { node_id: "inward" } }))).toContain("label");
    expect(messageOf(await answer(host, { method: "archive_node", params: { node_id: "inward", label: "   " } }))).toContain("label");
    expect(messageOf(await answer(host, { method: "nope", params: {} }))).toContain("Unknown method");
  });

  it("saves dirty nodes through the open window and succeeds when nothing is dirty", async () => {
    const section = node("/books/trial", "Unsaved.\n");
    const dirty = hostFor({ nodes: [section], dirty: ["inward"] });
    const wrote = ok<{ saved: string[]; dirty: boolean }>(await answer(dirty.host, { method: "save", params: {} }));
    expect(wrote).toEqual({ saved: ["inward"], dirty: false });
    expect(dirty.saved).toEqual([null]);
    expect(dirty.host.dirty.has("inward")).toBe(false);

    const one = hostFor({ nodes: [section], dirty: ["inward"] });
    const named = ok<{ saved: string[]; dirty: boolean }>(
      await answer(one.host, { method: "save", params: { node_id: "inward" } }),
    );
    expect(named.saved).toEqual(["inward"]);
    expect(one.saved).toEqual(["inward"]);

    const clean = hostFor({ nodes: [section] });
    const idle = ok<{ saved: string[]; dirty: boolean }>(await answer(clean.host, { method: "save", params: {} }));
    expect(idle).toEqual({ saved: [], dirty: false });
    expect(clean.saved).toEqual([null]);
  });

  it("refuses save for a missing node and when the window cannot save", async () => {
    const section = node("/books/trial", "Body.\n");
    const { host } = hostFor({ nodes: [section] });
    expect(messageOf(await answer(host, { method: "save", params: { node_id: "missing" } }))).toContain("No section");
    const closed = hostFor({ nodes: [section], save: undefined });
    closed.host.save = undefined;
    expect(messageOf(await answer(closed.host, { method: "save", params: {} }))).toContain("save");
  });

  it("archives the parked buffer, a clean editor, and a second copy", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-edge-"));
    const fs = nodeFs();
    const section = node(root, "Parked live.");
    await fs.mkdir(`${root}/manuscript`);
    await fs.writeText(`${root}/manuscript/010-inward.md`, serializeSection(header, "Disk.\n"));
    const parked = new Map<string, EditorState>();
    parked.set("inward", EditorState.create({ doc: "Parked live." }));
    const parkedHost = hostFor({
      root,
      nodes: [section],
      view: null,
      openId: null,
      editing: false,
      parked,
      fs,
      now: "2026-12-13T14:25:07.123Z",
    });
    const fromParked = ok<{ file_path: string }>(
      await answer(parkedHost.host, { method: "archive_node", params: { node_id: "inward", label: "parked" } }),
    );
    expect(await readFile(join(root, fromParked.file_path), "utf8")).toContain("Parked live.");

    const view = viewOf("Live.\n", 0);
    const editing = hostFor({
      root,
      nodes: [section],
      view,
      editorId: "inward",
      editing: true,
      fs,
      now: "2026-12-13T14:25:07.123Z",
    });
    const fromEditor = ok<{ file_path: string }>(
      await answer(editing.host, { method: "archive_node", params: { node_id: "inward", label: "live" } }),
    );
    expect(await readFile(join(root, fromEditor.file_path), "utf8")).toContain("Live.");

    const dirtySame = hostFor({
      root,
      nodes: [node(root, "Same.\n")],
      view: viewOf("Same.\n", 0),
      editorId: "inward",
      dirty: ["inward"],
      fs,
      now: "2026-12-13T14:25:07.123Z",
    });
    const flagged = ok<{ file_path: string }>(
      await answer(dirtySame.host, { method: "archive_node", params: { node_id: "inward", label: "flagged" } }),
    );
    expect(await readFile(join(root, flagged.file_path), "utf8")).toContain("Same.");
    expect(await readFile(join(root, flagged.file_path), "utf8")).not.toContain("Disk.");

    const closed = hostFor({
      root,
      nodes: [section],
      view: null,
      openId: null,
      editing: false,
      fs,
      now: "2026-12-13T14:25:07.123Z",
    });
    section.body = "Memory.\n";
    const first = ok<{ file_path: string }>(
      await answer(closed.host, { method: "archive_node", params: { node_id: "inward", label: "keep" } }),
    );
    const second = ok<{ file_path: string }>(
      await answer(closed.host, { method: "archive_node", params: { node_id: "inward", label: "keep" } }),
    );
    const third = ok<{ file_path: string }>(
      await answer(closed.host, { method: "archive_node", params: { node_id: "inward", label: "keep" } }),
    );
    expect(second.file_path).not.toBe(first.file_path);
    expect(second.file_path).toContain("-2.md");
    expect(third.file_path).toContain("-3.md");
    const unnamed = ok<{ file_path: string }>(
      await answer(closed.host, { method: "archive_node", params: { node_id: "inward", label: "!!!" } }),
    );
    expect(unnamed.file_path).toContain("snapshot");
  });

  it("reads the editor named by editorId and leaves a different editor alone", async () => {
    const root = "/books/trial";
    const inward = node(root, "Disk.", "inward", "010");
    const other = node(root, "Other.", "other", "020");
    const view = viewOf("Live.", 0);
    const { host } = hostFor({ nodes: [inward, other], view, editorId: "inward", openId: "other", editing: false });
    const read = ok<{ body: string }>(await answer(host, { method: "read_node", params: { node_id: "inward" } }));
    expect(read.body).toBe("Live.");
    const untouched = ok<{ body: string }>(await answer(host, { method: "read_node", params: { node_id: "other" } }));
    expect(untouched.body).toBe("Other.");
    const closed = hostFor({ nodes: [inward], view: null, openId: null, editing: false });
    expect(ok<{ body: string }>(await answer(closed.host, { method: "read_node", params: { node_id: "inward" } })).body).toBe("Disk.");

    const hash = hashOf("Other.", { ...header, id: "other", title: "other" });
    ok(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "other", expected_hash: hash, body: "Changed." },
      }),
    );
    expect(other.body).toBe("Changed.");
    expect(view.state.doc.toString()).toBe("Live.");

    const missing = hostFor({ nodes: [inward], view, openId: "ghost", editing: true });
    expect(ok(await answer(missing.host, { method: "get_place" }))).toEqual({ open: true, kind: "manuscript", dirty: false });
  });
});

describe("live manuscript", () => {
  it("lists the manuscript in tree order and reads the unsaved editor", async () => {
    const root = "/books/trial";
    const child = node(root, "Child words here.", "child", "010");
    const group: TreeNode = {
      kind: "group",
      header: { ...header, id: "naming", title: "Naming" },
      body: "Group words.",
      prefix: "010",
      slug: "naming",
      dir: `${root}/manuscript`,
      entryName: "010-naming",
      children: [child],
    };
    const section = node(root, "alpha beta gamma", "inward", "020");
    const trash: TreeNode = {
      kind: "group",
      header: { id: "trash", title: "Trash", synopsis: "", status: "idea", role: "body" },
      body: "",
      prefix: "",
      slug: "trash",
      dir: `${root}/manuscript`,
      entryName: "trash",
      children: [],
    };
    const view = viewOf("alpha beta UNSAVED", 0);
    const { host } = hostFor({ nodes: [group, section, trash], view, openId: "inward", editing: true });
    const listed = ok<{ nodes: Array<{ node_id: string; word_count: number; file_path: string; unit: string }> }>(
      await answer(host, { method: "list_nodes" }),
    );
    expect(listed.nodes.map((item) => item.node_id)).toEqual(["naming", "child", "inward"]);
    expect(listed.nodes[0].word_count).toBe(5);
    expect(listed.nodes[2].file_path).toBe("manuscript/020-inward.md");
    expect(listed.nodes[2].unit).toBe("text");
    expect(listed.nodes.find((item) => item.node_id === "trash")).toBeUndefined();

    const read = ok<{ body: string; hash: string; dirty: boolean; header: Header }>(
      await answer(host, { method: "read_node", params: { node_id: "inward" } }),
    );
    expect(read.body).toBe("alpha beta UNSAVED");
    expect(read.hash).toBe(hashOf("alpha beta UNSAVED"));
    expect(read.dirty).toBe(true);
    expect(read.header.title).toBe("Inward");
  });

  it("reports the caret, the paragraph, and the sentences around it", async () => {
    const body = "One. Two. Three.\n\nNext paragraph stays.";
    const view = viewOf(body, 6);
    const section = node("/books/trial", body);
    const { host } = hostFor({ nodes: [section], view, dirty: ["inward"] });
    const place = ok<{
      open: boolean;
      kind: string;
      node_id: string;
      line: number;
      line_text: string;
      paragraph: string;
      before: string;
      after: string;
      selection: { kind: string; at: number };
      dirty: boolean;
    }>(await answer(host, { method: "get_place" }));
    expect(place).toMatchObject({
      open: true,
      kind: "body",
      node_id: "inward",
      file_path: "manuscript/010-inward.md",
      dirty: true,
      selection: { kind: "caret", at: 6 },
      line: 1,
      line_text: "One. Two. Three.",
      paragraph: "One. Two. Three.",
      before: "One.",
      after: "Three.",
    });

    const later = viewOf(body, 20);
    const second = hostFor({ nodes: [section], view: later, dirty: ["inward"] });
    const next = ok<{ paragraph: string; before: string; after: string; line: number }>(
      await answer(second.host, { method: "get_place" }),
    );
    expect(next.paragraph).toBe("Next paragraph stays.");
    expect(next.line).toBe(3);
    expect(next.before).toBe("Three.");
    expect(next.after).toBe("");

    const boundary = viewOf(body, 5);
    const edge = hostFor({ nodes: [section], view: boundary });
    const atSentence = ok<{ before: string; after: string }>(await answer(edge.host, { method: "get_place" }));
    expect(atSentence.before).toBe("One.");
    expect(atSentence.after).toBe("Two.");

    const reading = hostFor({ nodes: [section], view, openId: "inward", editing: false });
    const idle = ok<{ open: boolean; kind: string; node_id: string; dirty: boolean; file_path: string }>(
      await answer(reading.host, { method: "get_place" }),
    );
    expect(idle).toMatchObject({ open: true, kind: "reading", node_id: "inward", dirty: false, file_path: "manuscript/010-inward.md" });
    const hidden = hostFor({ nodes: [section], view, openId: null, editing: true });
    const notBody = ok<{ kind: string; open: boolean; dirty: boolean }>(await answer(hidden.host, { method: "get_place" }));
    expect(notBody).toEqual({ open: true, kind: "manuscript", dirty: false });
    const book = hostFor({ nodes: [section], view: null, openId: null, editing: false });
    expect(ok(await answer(book.host, { method: "get_place" }))).toEqual({ open: true, kind: "manuscript", dirty: false });
  });

  it("applies an edit as one undoable change and keeps the selection on the same words", async () => {
    const body = "alpha beta gamma";
    const view = viewOf(body, 6, 10);
    const section = node("/books/trial", body);
    const { host, edited } = hostFor({ nodes: [section], view });
    const result = ok<{ hash: string; reason: string }>(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "inward", expected_hash: hashOf(body), body: "a beta gamma", reason: "shorten" },
      }),
    );
    expect(view.state.doc.toString()).toBe("a beta gamma");
    expect(view.state.selection.main.anchor).toBe(2);
    expect(view.state.selection.main.head).toBe(6);
    expect(view.state.sliceDoc(2, 6)).toBe("beta");
    expect(result.hash).toBe(hashOf("a beta gamma"));
    expect(result.reason).toBe("shorten");
    expect(edited).toEqual(["inward"]);
    expect(section.body).toBe("a beta gamma");
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(body);

    view.dispatch({ changes: { from: 0, insert: "Z" } });
    expect(view.state.doc.toString().startsWith("Z")).toBe(true);
  });

  it("leaves the caret on the same words when the edit is after the caret", async () => {
    const body = "alpha beta gamma";
    const view = viewOf(body, 6, 10);
    const section = node("/books/trial", body);
    const { host } = hostFor({ nodes: [section], view });
    ok(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "inward", expected_hash: hashOf(body), body: "alpha beta gamma!" },
      }),
    );
    expect(view.state.doc.toString()).toBe("alpha beta gamma!");
    expect(view.state.selection.main.anchor).toBe(6);
    expect(view.state.selection.main.head).toBe(10);
    expect(view.state.sliceDoc(6, 10)).toBe("beta");
  });

  it("clamps the caret when the edit removes the words it was holding", async () => {
    const body = "alpha beta gamma";
    const view = viewOf(body, 6, 10);
    const section = node("/books/trial", body);
    const { host } = hostFor({ nodes: [section], view });
    ok(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "inward", expected_hash: hashOf(body), body: "alpha  gamma" },
      }),
    );
    expect(view.state.doc.toString()).toBe("alpha  gamma");
    expect(view.state.selection.main.anchor).toBe(6);
    expect(view.state.selection.main.head).toBe(6);
  });

  it("leaves the open editor's caret when another chapter is edited", async () => {
    const body = "alpha beta gamma";
    const view = viewOf(body, 6, 10);
    const open = node("/books/trial", body, "inward", "010");
    const other = node("/books/trial", "Other chapter.", "other", "020");
    const { host } = hostFor({ nodes: [open, other], view });
    ok(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "other", expected_hash: hashOf("Other chapter.", { ...header, id: "other", title: "other" }), body: "Changed other." },
      }),
    );
    expect(view.state.doc.toString()).toBe(body);
    expect(view.state.selection.main.anchor).toBe(6);
    expect(view.state.selection.main.head).toBe(10);
    expect(other.body).toBe("Changed other.");
  });

  it("applies a regular-expression edit and rejects a pattern that does not match", async () => {
    const body = "alpha beta gamma";
    const section = node("/books/trial", body);
    const { host } = hostFor({ nodes: [section], view: null, openId: null, editing: false });
    ok(
      await answer(host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf(body),
          edits: [{ search: "b.ta", replace: "verse", regex: true }],
        },
      }),
    );
    expect(section.body).toBe("alpha verse gamma");
    const bad = await answer(host, {
      method: "edit_node",
      params: {
        node_id: "inward",
        expected_hash: hashOf(section.body),
        edits: [{ search: "(", replace: "x", regex: true }],
      },
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.message).toContain("regular expression");
    const missed = await answer(host, {
      method: "edit_node",
      params: {
        node_id: "inward",
        expected_hash: hashOf(section.body),
        edits: [{ search: "missing", replace: "x", regex: true }],
      },
    });
    expect(missed.ok).toBe(false);
    const empty = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(section.body), edits: [{ search: "", replace: "x" }] },
    });
    expect(empty.ok).toBe(false);
    const both = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(section.body), body: "x", edits: [] },
    });
    expect(both.ok).toBe(false);
    const neither = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(section.body) },
    });
    expect(neither.ok).toBe(false);
    const absent = await answer(host, {
      method: "edit_node",
      params: { node_id: "missing", expected_hash: "abc", body: "x" },
    });
    expect(absent.ok).toBe(false);
    if (!absent.ok) expect(absent.error.code).toBe("not_found");
    expect(section.body).toBe("alpha verse gamma");
  });

  it("rejects a stale hash and leaves the keystrokes in the editor", async () => {
    const body = "alpha beta gamma";
    const view = viewOf(body, 6);
    const section = node("/books/trial", body);
    const { host, edited } = hostFor({ nodes: [section], view });
    view.dispatch({ changes: { from: 0, insert: "Z" } });
    const result = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body), edits: [{ search: "alpha", replace: "omega" }] },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("conflict");
    expect(result.error.hash).toBe(hashOf(view.state.doc.toString()));
    expect(view.state.doc.toString()).toBe("Zalpha beta gamma");
    expect(edited).toEqual([]);
  });

  it("updates a parked editor so undo returns to the parked text", async () => {
    const parked = new Map<string, EditorState>();
    parked.set(
      "inward",
      EditorState.create({ doc: "Parked sentence.", extensions: [history()] }),
    );
    const section = node("/books/trial", "Parked sentence.");
    const { host } = hostFor({
      nodes: [section],
      view: null,
      openId: null,
      editing: false,
      parked,
    });
    ok(
      await answer(host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf("Parked sentence."),
          edits: [{ search: "Parked", replace: "Kept" }],
        },
      }),
    );
    expect(section.body).toBe("Kept sentence.");
    const state = parked.get("inward");
    expect(state?.doc.toString()).toBe("Kept sentence.");
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = new EditorView({ parent, state });
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("Parked sentence.");
  });

  it("updates a parked copy when the open editor is edited too", async () => {
    const body = "alpha beta gamma";
    const view = viewOf(body, 6, 10);
    const parked = new Map<string, EditorState>();
    parked.set("inward", EditorState.create({ doc: body, extensions: [history()] }));
    const section = node("/books/trial", body);
    const { host } = hostFor({ nodes: [section], view, parked });
    ok(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "inward", expected_hash: hashOf(body), body: "a beta gamma" },
      }),
    );
    expect(view.state.doc.toString()).toBe("a beta gamma");
    expect(view.state.sliceDoc(view.state.selection.main.anchor, view.state.selection.main.head)).toBe("beta");
    expect(parked.get("inward")?.doc.toString()).toBe("a beta gamma");
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(body);
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const parkedView = new EditorView({ parent, state: parked.get("inward") });
    expect(undo(parkedView)).toBe(true);
    expect(parkedView.state.doc.toString()).toBe(body);
  });

  it("edits a closed section that has no editor state", async () => {
    const section = node("/books/trial", "Closed text.");
    const { host } = hostFor({ nodes: [section], view: null, openId: null, editing: false });
    ok(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "inward", expected_hash: hashOf("Closed text."), body: "Open text." },
      }),
    );
    expect(section.body).toBe("Open text.");
    expect(host.dirty.has("inward")).toBe(true);
  });

  it("refuses an edit that would leave the book with a warning", async () => {
    const root = "/books/trial";
    const first = node(root, "Alpha.", "inward", "010");
    const second = node(root, "Beta.", "inward", "020");
    const view = viewOf("Alpha.", 0);
    const { host } = hostFor({ nodes: [first, second], view });
    const result = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf("Alpha."), body: "Changed." },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("invalid");
    expect(result.error.warnings?.join(" ")).toContain("Duplicate id");
    expect(view.state.doc.toString()).toBe("Alpha.");
  });

  it("searches live text, including a regular expression, and skips the trash", async () => {
    const root = "/books/trial";
    const section = node(root, "one two\nthree two\n", "inward", "010");
    const trashed = node(root, "two hidden", "gone", "010");
    const trash: TreeNode = {
      kind: "group",
      header: { id: "trash", title: "Trash", synopsis: "", status: "idea", role: "body" },
      body: "",
      prefix: "",
      slug: "trash",
      dir: `${root}/manuscript`,
      entryName: "trash",
      children: [trashed],
    };
    trashed.dir = `${root}/manuscript/trash`;
    const view = viewOf("one two\nthree TWO live\n", 0);
    const { host } = hostFor({ nodes: [section, trash], view });
    const hits = ok<{ hits: Array<{ node_id: string; line: number; snippet: string }> }>(
      await answer(host, { method: "search_book", params: { query: "two", regex: true } }),
    );
    expect(hits.hits).toEqual([
      { node_id: "inward", line: 1, snippet: "one two", file_path: "manuscript/010-inward.md" },
    ]);
    const live = ok<{ hits: Array<{ snippet: string }> }>(
      await answer(host, { method: "search_book", params: { query: "TWO" } }),
    );
    expect(live.hits.map((hit) => hit.snippet)).toEqual(["three TWO live"]);
    const scoped = ok<{ hits: unknown[] }>(
      await answer(host, { method: "search_book", params: { query: "hidden", scope: "gone" } }),
    );
    expect(scoped.hits).toHaveLength(1);
    const missingScope = await answer(host, { method: "search_book", params: { query: "two", scope: "nope" } });
    expect(missingScope.ok).toBe(false);
    const emptyQuery = await answer(host, { method: "search_book", params: { query: "" } });
    expect(emptyQuery.ok).toBe(false);
    const badRegex = await answer(host, { method: "search_book", params: { query: "(", regex: true } });
    expect(badRegex.ok).toBe(false);
  });

  it("archives the live buffer when the section is dirty and the disk copy when it is not", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-archive-"));
    const fs = nodeFs();
    const section = node(root, "Memory.\n");
    const disk = serializeSection(header, "Disk.\n");
    await fs.mkdir(`${root}/manuscript`);
    await fs.writeText(`${root}/manuscript/010-inward.md`, disk);
    const view = viewOf("Live.\n", 0);
    const dirty = hostFor({ root, nodes: [section], view, dirty: ["inward"], fs, now: "2026-12-13T14:25:07.123Z" });
    const archived = ok<{ file_path: string; hash: string }>(
      await answer(dirty.host, { method: "archive_node", params: { node_id: "inward", label: "Before edit" } }),
    );
    const snapshot = await readFile(join(root, archived.file_path), "utf8");
    expect(snapshot).toContain("Live.");
    expect(snapshot).not.toContain("Disk.");
    expect(await readFile(join(root, "manuscript", "010-inward.md"), "utf8")).toBe(disk);
    const meta = JSON.parse(await readFile(join(root, archived.file_path.replace(/\.md$/, ".json")), "utf8")) as {
      label: string;
      hash: string;
      nodeId: string;
    };
    expect(meta.label).toBe("Before edit");
    expect(meta.nodeId).toBe("inward");
    expect(meta.hash).toBe(archived.hash);
    expect(meta.hash).toBe(contentHash(snapshot));

    const clean = hostFor({ root, nodes: [section], view: null, openId: null, editing: false, fs });
    section.body = "Memory.\n";
    const stored = ok<{ file_path: string }>(
      await answer(clean.host, { method: "archive_node", params: { node_id: "inward", label: "disk" } }),
    );
    expect(await readFile(join(root, stored.file_path), "utf8")).toBe(disk);
  });

  it("replaces every non-overlapping match when replace_all is set, and only the first otherwise", async () => {
    const body = "a a a";
    const section = node("/books/trial", body);
    const { host } = hostFor({ nodes: [section], view: null, openId: null, editing: false });
    const missed = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body), edits: [{ search: "z", replace: "q", replace_all: true }] },
    });
    expect(messageOf(missed)).toBe(
      messageOf(
        await answer(host, {
          method: "edit_node",
          params: { node_id: "inward", expected_hash: hashOf(body), edits: [{ search: "z", replace: "q" }] },
        }),
      ),
    );
    expect(messageOf(missed)).toContain("No match for z.");
    expect(section.body).toBe(body);
    const badFlag = await answer(host, {
      method: "edit_node",
      params: {
        node_id: "inward",
        expected_hash: hashOf(body),
        edits: [{ search: "a", replace: "b", replace_all: "yes" }],
      },
    });
    expect(messageOf(badFlag)).toContain("replace_all");
    expect(section.body).toBe(body);

    ok(
      await answer(host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf(body),
          edits: [{ search: "a", replace: "b", replace_all: false }],
        },
      }),
    );
    expect(section.body).toBe("b a a");
    ok(
      await answer(host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf(section.body),
          edits: [
            { search: "a", replace: "b", replace_all: true },
            { search: "b", replace: "c" },
          ],
        },
      }),
    );
    expect(section.body).toBe("c b b");

    const overlap = node("/books/trial", "aaa");
    const again = hostFor({ nodes: [overlap], view: null, openId: null, editing: false });
    ok(
      await answer(again.host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf("aaa"),
          edits: [{ search: "aa", replace: "b", replace_all: true }],
        },
      }),
    );
    expect(overlap.body).toBe("ba");
    const literal = node("/books/trial", "a(b");
    const plain = hostFor({ nodes: [literal], view: null, openId: null, editing: false });
    ok(
      await answer(plain.host, {
        method: "edit_node",
        params: { node_id: "inward", expected_hash: hashOf("a(b"), edits: [{ search: "(", replace: "$&" }] },
      }),
    );
    expect(literal.body).toBe("a$&b");
    const patterned = node("/books/trial", "beta bit");
    const regex = hostFor({ nodes: [patterned], view: null, openId: null, editing: false });
    ok(
      await answer(regex.host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf("beta bit"),
          edits: [{ search: "b.t", replace: "X", regex: true, replace_all: true }],
        },
      }),
    );
    expect(patterned.body).toBe("Xa X");
    const firstOnly = node("/books/trial", "beta bit");
    const once = hostFor({ nodes: [firstOnly], view: null, openId: null, editing: false });
    ok(
      await answer(once.host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf("beta bit"),
          edits: [{ search: "b.t", replace: "X", regex: true }],
        },
      }),
    );
    expect(firstOnly.body).toBe("Xa bit");
    const prefixed = node("/books/trial", "zab");
    const prefixHost = hostFor({ nodes: [prefixed], view: null, openId: null, editing: false });
    ok(
      await answer(prefixHost.host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf("zab"),
          edits: [{ search: "a", replace: "Q", regex: true, replace_all: true }],
        },
      }),
    );
    expect(prefixed.body).toBe("zQb");
    const regexMiss = node("/books/trial", "ab");
    const regexMissHost = hostFor({ nodes: [regexMiss], view: null, openId: null, editing: false });
    const noRegex = await answer(regexMissHost.host, {
      method: "edit_node",
      params: {
        node_id: "inward",
        expected_hash: hashOf("ab"),
        edits: [{ search: "missing", replace: "x", regex: true, replace_all: true }],
      },
    });
    expect(messageOf(noRegex)).toBe("No match for missing.");
    expect(regexMiss.body).toBe("ab");
    const zeros = node("/books/trial", "ab");
    const empty = hostFor({ nodes: [zeros], view: null, openId: null, editing: false });
    ok(
      await answer(empty.host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf("ab"),
          edits: [{ search: "a*", replace: "X", regex: true, replace_all: true }],
        },
      }),
    );
    expect(zeros.body).toBe("XXbX");
    const stopped = node("/books/trial", "a a");
    const partial = hostFor({ nodes: [stopped], view: null, openId: null, editing: false });
    const halted = await answer(partial.host, {
      method: "edit_node",
      params: {
        node_id: "inward",
        expected_hash: hashOf("a a"),
        edits: [
          { search: "a", replace: "b", replace_all: true },
          { search: "missing", replace: "x" },
        ],
      },
    });
    expect(halted.ok).toBe(false);
    expect(stopped.body).toBe("a a");
  });

  it("changes named frontmatter fields, keeps the hash in step with read_node, and undoes as one edit", async () => {
    const body = "alpha beta";
    const section = node("/books/trial", body);
    let restores = 0;
    const view = viewOf(body, 6, 10, (id, next) => {
      expect(id).toBe("inward");
      restores += 1;
      section.header = next;
    });
    const { host, edited } = hostFor({ nodes: [section], view });
    view.dispatch({ changes: { from: 0, insert: "Q" } });
    expect(undo(view)).toBe(true);
    expect(restores).toBe(0);
    expect(view.state.doc.toString()).toBe(body);
    const read = ok<{ hash: string; header: Header; body: string }>(
      await answer(host, { method: "read_node", params: { node_id: "inward" } }),
    );
    expect(read.hash).toBe(hashOf(body));
    const changed = ok<{ hash: string }>(
      await answer(host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: read.hash,
          frontmatter: { synopsis: "Next: one" },
        },
      }),
    );
    expect(section.header.synopsis).toBe("Next: one");
    expect(section.header.title).toBe("Inward");
    expect(section.header.status).toBe("draft");
    expect(section.header.unit).toBe("text");
    expect(section.body).toBe(body);
    expect(view.state.doc.toString()).toBe(body);
    expect(view.state.sliceDoc(6, 10)).toBe("beta");
    expect(changed.hash).toBe(hashOf(body, section.header));
    expect(changed.hash).not.toBe(read.hash);
    expect(edited).toEqual(["inward"]);
    expect(restores).toBe(0);
    const listed = ok<{ nodes: Array<{ title: string }> }>(await answer(host, { method: "list_nodes" }));
    expect(listed.nodes[0].title).toBe("Inward");
    expect(undo(view)).toBe(true);
    expect(restores).toBe(1);
    expect(section.header.synopsis).toBe("Dependencies point inward.");
    expect(view.state.selection.main.anchor).toBe(6);
    expect(redo(view)).toBe(true);
    expect(restores).toBe(2);
    expect(section.header.synopsis).toBe("Next: one");

    view.dispatch({ changes: { from: 0, insert: "Z" } });
    expect(undo(view)).toBe(true);
    expect(restores).toBe(2);
    expect(section.header.synopsis).toBe("Next: one");
    expect(undo(view)).toBe(true);
    expect(restores).toBe(3);
    expect(section.header.synopsis).toBe("Dependencies point inward.");
    expect(redo(view)).toBe(true);

    const both = ok<{ hash: string }>(
      await answer(host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf(body, section.header),
          frontmatter: { title: "Inward still", status: "done", role: "front", unit: "chapter" },
          edits: [{ search: "alpha", replace: "a" }],
        },
      }),
    );
    expect(section.header.title).toBe("Inward still");
    expect(section.header.status).toBe("done");
    expect(section.header.role).toBe("front");
    expect(section.header.unit).toBe("chapter");
    expect(section.header.synopsis).toBe("Next: one");
    expect(view.state.doc.toString()).toBe("a beta");
    expect(both.hash).toBe(hashOf("a beta", section.header));
    const beforeUndo = restores;
    expect(undo(view)).toBe(true);
    expect(restores).toBe(beforeUndo + 1);
    expect(section.header.title).toBe("Inward");
    expect(section.header.status).toBe("draft");
    expect(section.header.role).toBe("body");
    expect(section.header.unit).toBe("text");
    expect(section.header.synopsis).toBe("Next: one");
    expect(view.state.doc.toString()).toBe(body);
  });

  it("keeps unrelated frontmatter lines and refuses a field the section does not edit", async () => {
    const body = "Body.\n";
    const section = node("/books/trial", body);
    section.header = { id: "inward", title: "A: B", synopsis: "Keep.", status: "draft", role: "body", break: true };
    const { host } = hostFor({ nodes: [section], view: null, openId: null, editing: false });
    const before = serializeSection(section.header, body).split("\n");
    const read = ok<{ hash: string }>(await answer(host, { method: "read_node", params: { node_id: "inward" } }));
    ok(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "inward", expected_hash: read.hash, frontmatter: { synopsis: "Next: one" } },
      }),
    );
    const after = serializeSection(section.header, body).split("\n");
    const changed = before.map((line, index) => (line === after[index] ? -1 : index)).filter((index) => index >= 0);
    expect(changed).toEqual([3]);
    expect(after[3]).toBe('synopsis: "Next: one"');
    expect(section.header.break).toBe(true);
    expect(section.header.title).toBe("A: B");

    const stale = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: read.hash, frontmatter: { title: "Nope" } },
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.hash).toBe(hashOf(body, section.header));
    expect(section.header.title).toBe("A: B");

    const id = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body, section.header), frontmatter: { id: "other" } },
    });
    expect(messageOf(id)).toContain("id");
    const unknown = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body, section.header), frontmatter: { break: "false" } },
    });
    expect(messageOf(unknown)).toContain("break");
    const status = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body, section.header), frontmatter: { status: "published" } },
    });
    expect(messageOf(status)).toContain("Status");
    const role = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body, section.header), frontmatter: { role: "side" } },
    });
    expect(role.ok).toBe(false);
    if (!role.ok) {
      expect(role.error.code).toBe("bad_request");
      expect(role.error.message).toBe('Role "side" is not front or body.');
    }
    const back = ok<{ hash: string }>(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "inward", expected_hash: hashOf(body, section.header), frontmatter: { role: "body" } },
      }),
    );
    expect(section.header.role).toBe("body");
    expect(back.hash).toBe(hashOf(body, section.header));
    const unit = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body, section.header), frontmatter: { unit: "maybe" } },
    });
    expect(messageOf(unit)).toContain("Unit");
    const missing = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body, section.header), frontmatter: null },
    });
    expect(messageOf(missing)).toContain("map");
    const list = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body, section.header), frontmatter: ["synopsis"] },
    });
    expect(messageOf(list)).toContain("map");
    const empty = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body, section.header), frontmatter: {} },
    });
    expect(messageOf(empty)).toContain("field");
    const none = await answer(host, {
      method: "edit_node",
      params: { node_id: "inward", expected_hash: hashOf(body, section.header), body: "x", frontmatter: { synopsis: 1 } },
    });
    expect(none.ok).toBe(false);
    expect(section.body).toBe(body);
    expect(section.header.synopsis).toBe("Next: one");
  });

  it("undoes a frontmatter edit stored on a section that is not on screen", async () => {
    const section = node("/books/trial", "Parked sentence.");
    const parked = new Map<string, EditorState>();
    parked.set(
      "inward",
      EditorState.create({
        doc: "Parked sentence.",
        extensions: [history(), headerHistory((_id, next) => {
          section.header = next;
        })],
      }),
    );
    const { host } = hostFor({ nodes: [section], view: null, openId: null, editing: false, parked });
    ok(
      await answer(host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: hashOf("Parked sentence."),
          frontmatter: { synopsis: "Held." },
        },
      }),
    );
    expect(section.header.synopsis).toBe("Held.");
    expect(host.dirty.has("inward")).toBe(true);
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = new EditorView({ parent, state: parked.get("inward")! });
    expect(undo(view)).toBe(true);
    expect(section.header.synopsis).toBe("Dependencies point inward.");
    expect(view.state.doc.toString()).toBe("Parked sentence.");
  });

  it("leaves the section alone when frontmatter names the values it already has", async () => {
    const body = "alpha beta";
    const section = node("/books/trial", body);
    const { host, edited } = hostFor({ nodes: [section], view: null, openId: null, editing: false });
    const read = ok<{ hash: string }>(await answer(host, { method: "read_node", params: { node_id: "inward" } }));
    const same = ok<{ hash: string }>(
      await answer(host, {
        method: "edit_node",
        params: {
          node_id: "inward",
          expected_hash: read.hash,
          frontmatter: { synopsis: section.header.synopsis, title: section.header.title },
        },
      }),
    );
    expect(same.hash).toBe(read.hash);
    expect(edited).toEqual([]);
    expect(host.dirty.has("inward")).toBe(false);
    expect(section.header.synopsis).toBe("Dependencies point inward.");
  });

  it("keeps a frontmatter undo across a keystroke that is not history, and archives when the file is missing", async () => {
    const body = "alpha beta";
    const section = node("/books/trial", body);
    const view = viewOf(body, 0, 0, (_id, next) => {
      section.header = next;
    });
    const { host } = hostFor({ nodes: [section], view });
    ok(
      await answer(host, {
        method: "edit_node",
        params: { node_id: "inward", expected_hash: hashOf(body), frontmatter: { synopsis: "Held." } },
      }),
    );
    view.dispatch({ changes: { from: 0, insert: "Z" }, annotations: Transaction.addToHistory.of(false) });
    expect(undo(view)).toBe(true);
    expect(section.header.synopsis).toBe("Dependencies point inward.");
    expect(view.state.doc.toString()).toBe("Zalpha beta");

    const root = await mkdtemp(join(tmpdir(), "bookwriter-missing-"));
    const missing = node(root, "Memory.\n");
    const fs = nodeFs();
    const closed = hostFor({ root, nodes: [missing], view: null, openId: null, editing: false, fs });
    const archived = ok<{ file_path: string }>(
      await answer(closed.host, { method: "archive_node", params: { node_id: "inward", label: "fallback" } }),
    );
    expect(await readFile(join(root, archived.file_path), "utf8")).toContain("Memory.");
  });

  it("reads the current text of a chapter that is not open after an earlier visit", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-revisit-"));
    const fs = nodeFs();
    const alphaHeader = { ...header, id: "alpha", title: "alpha" };
    const betaHeader = { ...header, id: "beta", title: "beta" };
    const alpha = node(root, "Saved later.\n", "alpha", "010");
    const beta = node(root, "Chapter B.\n", "beta", "020");
    await fs.mkdir(`${root}/manuscript`);
    await fs.writeText(`${root}/manuscript/010-alpha.md`, serializeSection(alphaHeader, "Saved later.\n"));
    await fs.writeText(`${root}/manuscript/020-beta.md`, serializeSection(betaHeader, "Chapter B.\n"));
    const frames: ParkedFrame[] = [
      { id: "alpha", state: EditorState.create({ doc: "Earlier visit.\n", extensions: [history()] }) },
      { id: "beta", state: EditorState.create({ doc: "Chapter B.\n" }) },
      { id: "alpha", state: EditorState.create({ doc: "Saved later.\n", extensions: [history()] }) },
    ];
    const written: string[] = [];
    const { host } = hostFor({
      root,
      nodes: [alpha, beta],
      view: viewOf("Chapter B.\n", 0),
      openId: "beta",
      editorId: "beta",
      editing: true,
      fs,
      save: async () => {
        written.push(alpha.body);
        await fs.writeText(`${root}/manuscript/010-alpha.md`, serializeSection(alpha.header, alpha.body));
        return { saved: ["alpha"], dirty: false };
      },
    });
    host.parkedState = (id) => parkedStateIn(frames, id);
    host.setParkedState = (id, state) => writeParkedState(frames, id, state);

    const read = ok<{ body: string; hash: string; dirty: boolean }>(
      await answer(host, { method: "read_node", params: { node_id: "alpha" } }),
    );
    expect(read.body).toBe("Saved later.\n");
    expect(read.hash).toBe(hashOf("Saved later.\n", alphaHeader));
    expect(read.dirty).toBe(false);

    const listed = ok<{ nodes: Array<{ node_id: string; word_count: number }> }>(
      await answer(host, { method: "list_nodes" }),
    );
    expect(listed.nodes.find((item) => item.node_id === "alpha")?.word_count).toBe(2);

    const currentHits = ok<{ hits: Array<{ snippet: string }> }>(
      await answer(host, { method: "search_book", params: { query: "Saved later" } }),
    );
    expect(currentHits.hits.map((hit) => hit.snippet)).toEqual(["Saved later."]);
    const staleHits = ok<{ hits: unknown[] }>(
      await answer(host, { method: "search_book", params: { query: "Earlier visit" } }),
    );
    expect(staleHits.hits).toEqual([]);

    const archived = ok<{ file_path: string }>(
      await answer(host, { method: "archive_node", params: { node_id: "alpha", label: "current" } }),
    );
    expect(await readFile(join(root, archived.file_path), "utf8")).toContain("Saved later.");
    expect(await readFile(join(root, archived.file_path), "utf8")).not.toContain("Earlier visit.");

    const staleEdit = await answer(host, {
      method: "edit_node",
      params: {
        node_id: "alpha",
        expected_hash: hashOf("Earlier visit.\n", alphaHeader),
        body: "From stale.\n",
      },
    });
    expect(staleEdit.ok).toBe(false);
    if (!staleEdit.ok) expect(staleEdit.error.code).toBe("conflict");
    expect(alpha.body).toBe("Saved later.\n");

    ok(
      await answer(host, {
        method: "edit_node",
        params: {
          node_id: "alpha",
          expected_hash: read.hash,
          edits: [{ search: "later", replace: "again" }],
        },
      }),
    );
    expect(alpha.body).toBe("Saved again.\n");
    expect(frames[0].state?.doc.toString()).toBe("Saved again.\n");
    expect(frames[2].state?.doc.toString()).toBe("Saved again.\n");
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const parkedView = new EditorView({ parent, state: frames[2].state! });
    expect(undo(parkedView)).toBe(true);
    expect(parkedView.state.doc.toString()).toBe("Saved later.\n");

    ok(await answer(host, { method: "save", params: { node_id: "alpha" } }));
    expect(written).toEqual(["Saved again.\n"]);
    expect(await readFile(join(root, "manuscript", "010-alpha.md"), "utf8")).toContain("Saved again.");
    expect(await readFile(join(root, "manuscript", "010-alpha.md"), "utf8")).not.toContain("Earlier visit.");
    expect(await readFile(join(root, "manuscript", "010-alpha.md"), "utf8")).not.toContain("From stale.");
  });

  it("reads a reading-view edit after an older prose visit left a parked snapshot", async () => {
    const root = "/books/trial";
    const alpha = node(root, "Reading edit.\n", "alpha", "010");
    const beta = node(root, "Chapter B.\n", "beta", "020");
    const frames: ParkedFrame[] = [
      { id: "alpha", state: EditorState.create({ doc: "Earlier prose.\n" }) },
      { id: "alpha", state: null },
    ];
    const { host } = hostFor({
      root,
      nodes: [alpha, beta],
      view: viewOf("Chapter B.\n", 0),
      openId: "beta",
      editorId: "beta",
      editing: true,
    });
    host.parkedState = (id) => parkedStateIn(frames, id);
    const read = ok<{ body: string; dirty: boolean }>(
      await answer(host, { method: "read_node", params: { node_id: "alpha" } }),
    );
    expect(read.body).toBe("Reading edit.\n");
    expect(read.dirty).toBe(false);
  });

  it("reads unsaved parked text from the chapter body after leaving it", async () => {
    const alpha = node("/books/trial", "Unsaved parked.\n", "alpha", "010");
    const beta = node("/books/trial", "Chapter B.\n", "beta", "020");
    const { host } = hostFor({
      nodes: [alpha, beta],
      view: viewOf("Chapter B.\n", 0),
      openId: "beta",
      editorId: "beta",
      editing: true,
      dirty: ["alpha"],
    });
    const read = ok<{ body: string; dirty: boolean }>(
      await answer(host, { method: "read_node", params: { node_id: "alpha" } }),
    );
    expect(read.body).toBe("Unsaved parked.\n");
    expect(read.dirty).toBe(true);
  });
});
