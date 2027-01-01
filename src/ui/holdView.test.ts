// @vitest-environment happy-dom
import { history } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import type { TreeNode } from "../internals/model";
import { writeChange } from "../live/edit";
import { mapHeldPlace, restoreHeldView, type HeldView, type ViewPanes } from "./holdView";
import { renderSection } from "./preview";
import { selectionOffsets } from "./renderedCaret";

const BODY = [
  "Opening paragraph stays above the fold.",
  "The writer is holding Paragraph Keep these words.",
  "A later paragraph sits after the caret.",
].join("\n\n");

function section(body: string, id = "inward"): TreeNode {
  return {
    kind: "section",
    header: { id, title: "Inward", synopsis: "", status: "draft", role: "body", unit: "text" },
    body,
    prefix: "010",
    slug: id,
    dir: "",
    entryName: `010-${id}.md`,
    children: [],
  };
}

function mountPanes(body: string): ViewPanes & { previewRoot: HTMLElement } {
  document.body.innerHTML = `
    <div class="outline-column" style="height:80px;overflow:auto"><div id="outline"></div></div>
    <div id="editor-host" class="editor-host" style="height:80px;overflow:auto"></div>
    <article id="reading" class="reading" hidden></article>
    <aside id="preview" class="preview" contenteditable="true" style="height:80px;overflow:auto"></aside>
  `;
  const preview = document.querySelector<HTMLElement>("#preview")!;
  preview.innerHTML = renderSection(section(body), [], undefined).html;
  return {
    markdown: document.querySelector<HTMLElement>("#editor-host")!,
    preview,
    reading: document.querySelector<HTMLElement>("#reading")!,
    outline: document.querySelector<HTMLElement>(".outline-column")!,
    previewRoot: preview,
  };
}

/** Replacing the preview DOM drops the rendered selection, as the window does today. */
function paintPreview(preview: HTMLElement, body: string): void {
  preview.innerHTML = renderSection(section(body), [], undefined).html;
  document.getSelection()?.removeAllRanges();
  preview.scrollTop = 0;
}

function selectPreview(preview: HTMLElement, phrase: string): void {
  const span = [...preview.querySelectorAll("[data-src]")].find((node) => node.textContent?.includes(phrase));
  const text = span?.firstChild;
  if (!(text instanceof Text) || !span?.textContent) throw new Error(`no preview text for ${phrase}`);
  const start = span.textContent.indexOf(phrase);
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, start + phrase.length);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function previewPlace(preview: HTMLElement, body: string): { anchor: number; head: number } {
  const selection = document.getSelection();
  if (!selection) throw new Error("no selection");
  const offsets = selectionOffsets(preview, selection, body);
  if (!offsets) throw new Error("preview selection did not map");
  return { anchor: offsets.anchor, head: offsets.head };
}

function heldFrom(panes: ViewPanes, markdown: HeldView["markdown"], rendered: HeldView["rendered"]): HeldView {
  return {
    markdownScroll: panes.markdown.scrollTop,
    previewScroll: panes.preview.scrollTop,
    readingScroll: panes.reading.scrollTop,
    outlineScroll: panes.outline.scrollTop,
    markdown,
    rendered,
  };
}

function editorOf(body: string, anchor: number, head: number): EditorView {
  return new EditorView({
    parent: document.querySelector("#editor-host")!,
    state: EditorState.create({
      doc: body,
      selection: EditorSelection.range(anchor, head),
      extensions: [history()],
    }),
  });
}

describe("held place", () => {
  it("shifts the caret by the length change when text is inserted before it", () => {
    const caret = BODY.indexOf("Keep these words");
    const next = `Lead sentence.\n\n${BODY}`;
    const mapped = mapHeldPlace(BODY, next, { anchor: caret, head: caret });
    expect(mapped).toEqual({ anchor: caret + "Lead sentence.\n\n".length, head: caret + "Lead sentence.\n\n".length });
    expect(next.slice(mapped.anchor, mapped.anchor + "Keep".length)).toBe("Keep");
  });

  it("leaves the caret on the same words when text is inserted after it", () => {
    const caret = BODY.indexOf("Keep these words");
    const next = `${BODY}\n\nTail sentence.`;
    expect(mapHeldPlace(BODY, next, { anchor: caret, head: caret + 4 })).toEqual({ anchor: caret, head: caret + 4 });
  });

  it("clamps the caret when the edit removes the words it was holding", () => {
    const from = BODY.indexOf("Keep these words");
    const to = from + "Keep these words".length;
    const next = BODY.replace("Keep these words", "");
    const mapped = mapHeldPlace(BODY, next, { anchor: from, head: to });
    expect(mapped.anchor).toBe(from);
    expect(mapped.head).toBe(from);
    expect(next.slice(mapped.anchor, mapped.anchor + 1)).toBe(".");
  });
});

describe("outside edit hold", () => {
  it("keeps the caret, the selection, and the scroll when text is inserted before the caret", () => {
    const panes = mountPanes(BODY);
    const phrase = "Keep these words";
    const anchor = BODY.indexOf(phrase);
    const head = anchor + phrase.length;
    const view = editorOf(BODY, anchor, head);
    selectPreview(panes.preview, phrase);
    panes.markdown.scrollTop = 24;
    panes.preview.scrollTop = 36;
    panes.outline.scrollTop = 12;
    const held = heldFrom(panes, { anchor, head }, previewPlace(panes.preview, BODY));
    const next = `Lead sentence.\n\n${BODY}`;

    writeChange(view, next, true);
    paintPreview(panes.preview, next);
    restoreHeldView(held, BODY, next, panes, next);

    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(phrase);
    expect(previewPlace(panes.preview, next)).toEqual(mapHeldPlace(BODY, next, { anchor, head }));
    expect(panes.preview.textContent).toContain(phrase);
    expect(document.getSelection()?.toString()).toBe(phrase);
    expect(panes.markdown.scrollTop).toBe(24);
    expect(panes.preview.scrollTop).toBe(36);
    expect(panes.outline.scrollTop).toBe(12);
  });

  it("keeps the caret, the selection, and the scroll when text is inserted after the caret", () => {
    const panes = mountPanes(BODY);
    const phrase = "Keep these words";
    const anchor = BODY.indexOf(phrase);
    const head = anchor + phrase.length;
    const view = editorOf(BODY, anchor, head);
    selectPreview(panes.preview, phrase);
    panes.markdown.scrollTop = 18;
    panes.preview.scrollTop = 22;
    const held = heldFrom(panes, { anchor, head }, previewPlace(panes.preview, BODY));
    const next = `${BODY}\n\nTail sentence.`;

    writeChange(view, next, true);
    paintPreview(panes.preview, next);
    restoreHeldView(held, BODY, next, panes, next);

    expect(view.state.selection.main.anchor).toBe(anchor);
    expect(view.state.selection.main.head).toBe(head);
    expect(document.getSelection()?.toString()).toBe(phrase);
    expect(panes.markdown.scrollTop).toBe(18);
    expect(panes.preview.scrollTop).toBe(22);
  });

  it("leaves the open chapter's caret and scroll when another chapter is edited", () => {
    const panes = mountPanes(BODY);
    const phrase = "Keep these words";
    const anchor = BODY.indexOf(phrase);
    const view = editorOf(BODY, anchor, anchor);
    selectPreview(panes.preview, phrase);
    panes.markdown.scrollTop = 16;
    panes.preview.scrollTop = 28;
    const held = heldFrom(panes, { anchor, head: anchor }, previewPlace(panes.preview, BODY));

    paintPreview(panes.preview, BODY);
    restoreHeldView(held, BODY, BODY, panes, BODY);

    expect(view.state.selection.main.head).toBe(anchor);
    expect(document.getSelection()?.toString()).toBe(phrase);
    expect(panes.markdown.scrollTop).toBe(16);
    expect(panes.preview.scrollTop).toBe(28);
    expect(panes.preview.textContent).toContain("Inward");
  });

  it("clamps the caret and keeps the scroll when the edit removes the caret's text", () => {
    const panes = mountPanes(BODY);
    const phrase = "Keep these words";
    const anchor = BODY.indexOf(phrase);
    const head = anchor + phrase.length;
    const view = editorOf(BODY, anchor, head);
    selectPreview(panes.preview, phrase);
    panes.markdown.scrollTop = 20;
    panes.preview.scrollTop = 30;
    const held = heldFrom(panes, { anchor, head }, previewPlace(panes.preview, BODY));
    const next = BODY.replace(phrase, "");

    writeChange(view, next, true);
    paintPreview(panes.preview, next);
    restoreHeldView(held, BODY, next, panes, next);

    const mapped = mapHeldPlace(BODY, next, { anchor, head });
    expect(view.state.selection.main.anchor).toBe(mapped.anchor);
    expect(view.state.selection.main.head).toBe(mapped.head);
    expect(previewPlace(panes.preview, next)).toEqual(mapped);
    expect(panes.markdown.scrollTop).toBe(20);
    expect(panes.preview.scrollTop).toBe(30);
    expect(next.includes(phrase)).toBe(false);
  });
});
