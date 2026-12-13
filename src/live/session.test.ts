// @vitest-environment happy-dom
import { history, undo } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Fs } from "../internals/book";
import { serializeSection, type Header, type TreeNode } from "../internals/model";
import { nodeFs } from "../nodeFs";
import { contentHash } from "./hash";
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

function viewOf(doc: string, anchor: number, head = anchor): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  return new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.range(anchor, head),
      extensions: [history()],
    }),
  });
}

function hostFor(options: {
  root?: string;
  nodes: TreeNode[];
  view?: EditorView | null;
  openId?: string | null;
  editing?: boolean;
  dirty?: string[];
  parked?: Map<string, EditorState>;
  fs?: Fs;
  now?: string;
}): { host: LiveHost; edited: string[]; parked: Map<string, EditorState> } {
  const parked = options.parked ?? new Map<string, EditorState>();
  const edited: string[] = [];
  const host: LiveHost = {
    root: options.root ?? "/books/trial",
    title: "Trial",
    nodes: options.nodes,
    openId: options.openId === undefined ? "inward" : options.openId,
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
  };
  return { host, edited, parked };
}

function rejectingFs(): Fs {
  const fail = (path: string) => Promise.reject(new Error(`unexpected write ${path}`));
  return {
    readText: () => Promise.reject(new Error("missing")),
    readBytes: () => Promise.reject(new Error("missing")),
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

describe("live manuscript edges", () => {
  it("pins the boundaries a mutant would move", async () => {
    const root = "/books/trial";
    const many = `${"a ".repeat(120)}`;
    const section = node(root, many);
    const { host } = hostFor({ nodes: [section], view: null, openId: null, editing: false, now: "2026-12-13T14:25:07.123Z" });
    const hits = ok<{ hits: unknown[] }>(await answer(host, { method: "search_book", params: { query: "a" } }));
    expect(hits.hits).toHaveLength(100);
    const emptyMatch = ok<{ hits: Array<{ snippet: string }> }>(
      await answer(host, { method: "search_book", params: { query: "a*", regex: true } }),
    );
    expect(emptyMatch.hits.length).toBeGreaterThan(0);
    expect(await answer(host, { method: "nope" })).toMatchObject({ ok: false });
    expect(await answer(host, null)).toMatchObject({ ok: false });
    expect(await answer(host, { method: "", params: {} })).toMatchObject({ ok: false });
    expect(await answer(host, { method: "list_nodes", params: [] })).toMatchObject({ ok: false });
    expect(await answer(host, { method: "edit_node", params: { node_id: "inward" } })).toMatchObject({ ok: false });
    expect(await answer(host, { method: "edit_node", params: { node_id: "inward", expected_hash: "x", edits: [] } })).toMatchObject({ ok: false });
    expect(await answer(host, { method: "edit_node", params: { node_id: "inward", expected_hash: "x", edits: [null] } })).toMatchObject({ ok: false });
    expect(await answer(host, { method: "edit_node", params: { node_id: "inward", expected_hash: "x", edits: [{ search: "a" }] } })).toMatchObject({ ok: false });
    const archived = ok<{ file_path: string }>(
      await answer({ ...host, fs: nodeFs(), root: (await import("node:os")).tmpdir() }, { method: "archive_node", params: { node_id: "inward", label: "!!!" } }),
    );
    expect(archived.file_path.endsWith(".md") || archived.file_path.includes("snapshot")).toBe(true);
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
});
