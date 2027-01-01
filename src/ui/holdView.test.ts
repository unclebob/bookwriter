// @vitest-environment happy-dom
import { history } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import type { TreeNode } from "../internals/model";
import { writeChange } from "../live/edit";
import {
  captureHeldView,
  caretSectionId,
  editorHoldsSection,
  heldRendered,
  heldSectionBody,
  mapHeldPlace,
  mappedMarkdownPlace,
  nodeNamed,
  paneFor,
  pickRenderedRoot,
  rangeInRoot,
  renderedPane,
  renderedPlaceId,
  selectionRangeCount,
  restoreHeldView,
  samePlace,
  textPoint,
  selectionContains,
  selectionInside,
  storedNodeBody,
  type HeldView,
  type ViewPanes,
} from "./holdView";
import { renderGroup, renderSection } from "./preview";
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

describe("held view capture", () => {
  it("records the pane scrolls and the markdown place", () => {
    const panes = mountPanes(BODY);
    panes.markdown.scrollTop = 11;
    panes.preview.scrollTop = 13;
    panes.reading.scrollTop = 15;
    panes.outline.scrollTop = 17;
    expect(captureHeldView(panes, { anchor: 2, head: 4 }, null)).toEqual({
      markdownScroll: 11,
      previewScroll: 13,
      readingScroll: 15,
      outlineScroll: 17,
      markdown: { anchor: 2, head: 4 },
      rendered: null,
    });
  });

  it("prefers the visible reading pane when both panes still hold the section", () => {
    const panes = mountPanes(BODY);
    panes.reading.hidden = false;
    panes.reading.innerHTML = panes.preview.innerHTML;
    panes.preview.hidden = true;
    expect(renderedPane(panes, "inward")).toBe(panes.reading);
    panes.reading.hidden = true;
    panes.preview.hidden = false;
    expect(renderedPane(panes, "inward")).toBe(panes.preview);
    panes.preview.innerHTML = "";
    panes.reading.hidden = true;
    panes.reading.innerHTML = renderSection(section(BODY), [], undefined).html;
    expect(renderedPane(panes, "inward")).toBe(panes.reading);
    expect(renderedPane(panes, "missing")).toBeNull();
  });

  it("reads the live buffer when that section is loaded, and the stored body otherwise", () => {
    expect(heldSectionBody(null, "live", false, "stored")).toBe("live");
    expect(heldSectionBody("inward", "live", true, "stored")).toBe("live");
    expect(heldSectionBody("inward", "live", false, "stored")).toBe("stored");
    expect(editorHoldsSection(true, "inward", null, "inward")).toBe(true);
    expect(editorHoldsSection(false, "folder", "inward", "inward")).toBe(true);
    expect(editorHoldsSection(false, "folder", null, "inward")).toBe(false);
    expect(mappedMarkdownPlace(BODY, BODY, { anchor: 1, head: 1 })).toBeNull();
    expect(samePlace({ anchor: 1, head: 2 }, { anchor: 1, head: 2 })).toBe(true);
    expect(samePlace({ anchor: 1, head: 2 }, { anchor: 1, head: 3 })).toBe(false);
    expect(pickRenderedRoot("reading", false, true, false, true)).toBe("reading");
    expect(pickRenderedRoot(null, true, false, true, false)).toBe("reading");
    expect(pickRenderedRoot(null, false, true, false, true)).toBe("preview");
    expect(pickRenderedRoot(null, true, true, false, false)).toBeNull();
    expect(heldRendered({ anchor: 1, head: 2 }, "inward")).toEqual({ id: "inward", anchor: 1, head: 2 });
    expect(heldRendered(null, "inward")).toBeNull();
    expect(selectionInside(1, true)).toBe(true);
    expect(selectionInside(0, true)).toBe(false);
    expect(storedNodeBody(null)).toBe("");
    expect(storedNodeBody("kept")).toBe("kept");
    expect(caretSectionId(undefined)).toBeNull();
    expect(caretSectionId("inward")).toBe("inward");
    expect(selectionContains(1, true)).toBe(true);
    expect(selectionContains(0, true)).toBe(false);
    const reading = document.createElement("article");
    const preview = document.createElement("aside");
    expect(paneFor("reading", reading, preview)).toBe(reading);
    expect(paneFor("preview", reading, preview)).toBe(preview);
    expect(paneFor(null, reading, preview)).toBeNull();
    expect(nodeNamed(null, "inward")).toBeNull();
    expect(nodeNamed([section(BODY)], "missing")).toBeNull();
    expect(nodeNamed([section(BODY)], "inward")?.header.id).toBe("inward");
    const panes = mountPanes(BODY);
    expect(rangeInRoot(panes.preview, null)).toBe(false);
    selectPreview(panes.preview, "Keep these words");
    expect(rangeInRoot(panes.preview, document.getSelection())).toBe(true);
    expect(rangeInRoot(panes.reading, document.getSelection())).toBe(false);
    expect(selectionRangeCount(null)).toBe(0);
    expect(renderedPlaceId(null)).toBeNull();
    expect(renderedPlaceId({ id: "inward", anchor: 0, head: 0 })).toBe("inward");
    expect(editorHoldsSection(true, "other", null, "inward")).toBe(false);
    expect(mappedMarkdownPlace(BODY, `${BODY}!`, { anchor: 1, head: 1 })).toEqual({ anchor: 1, head: 1 });
    expect(mapHeldPlace(BODY, BODY, { anchor: -4, head: BODY.length + 9 })).toEqual({ anchor: 0, head: BODY.length });
    const quoted = section(BODY, 'say"hi');
    panes.preview.hidden = false;
    panes.reading.hidden = true;
    panes.preview.innerHTML = renderSection(quoted, [], undefined).html;
    expect(renderedPane(panes, 'say"hi')).toBe(panes.preview);
    const split = document.createElement("span");
    split.dataset.src = "0";
    split.append(document.createTextNode("ab"), document.createTextNode("cd"));
    expect(textPoint(split, 0)).toEqual({ node: split.firstChild, offset: 0 });
    expect(textPoint(split, 2)).toEqual({ node: split.firstChild, offset: 2 });
    expect(textPoint(split, 3)).toEqual({ node: split.lastChild, offset: 1 });
    const emptySel = document.getSelection();
    emptySel?.removeAllRanges();
    expect(rangeInRoot(panes.preview, emptySel)).toBe(false);
    panes.preview.innerHTML = `<section data-id="inward"><p><span data-src="0"></span><span data-src="4">Keep</span></p></section>`;
    restoreHeldView(
      { markdownScroll: 0, previewScroll: 0, readingScroll: 0, outlineScroll: 0, markdown: { anchor: 0, head: 0 }, rendered: { id: "inward", anchor: 0, head: 4 } },
      "Keep",
      "Keep",
      panes,
      "Keep",
    );
    expect(document.getSelection()?.rangeCount ?? 0).toBe(0);
  });
});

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
    const held = heldFrom(panes, { anchor, head }, { ...previewPlace(panes.preview, BODY), id: "inward" });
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
    const held = heldFrom(panes, { anchor, head }, { ...previewPlace(panes.preview, BODY), id: "inward" });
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
    const held = heldFrom(panes, { anchor, head: anchor }, { ...previewPlace(panes.preview, BODY), id: "inward" });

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
    const held = heldFrom(panes, { anchor, head }, { ...previewPlace(panes.preview, BODY), id: "inward" });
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

  it("keeps a reading-view selection on the same words after that section is edited", () => {
    const panes = mountPanes(BODY);
    const group: TreeNode = {
      kind: "group",
      header: { id: "folder", title: "Folder", synopsis: "", status: "draft", role: "body", unit: "chapter" },
      body: "Folder prose.",
      prefix: "010",
      slug: "folder",
      dir: "",
      entryName: "010-folder",
      children: [section(BODY)],
    };
    panes.reading.hidden = false;
    panes.reading.innerHTML = renderGroup(group, [], undefined).html;
    const phrase = "Keep these words";
    selectPreview(panes.reading, phrase);
    panes.reading.scrollTop = 40;
    const place = previewPlace(panes.reading, BODY);
    const held = heldFrom(panes, { anchor: 0, head: 0 }, { ...place, id: "inward" });
    const next = `Lead sentence.\n\n${BODY}`;
    panes.reading.innerHTML = renderGroup({ ...group, children: [section(next)] }, [], undefined).html;
    document.getSelection()?.removeAllRanges();
    panes.reading.scrollTop = 0;

    restoreHeldView(held, BODY, next, panes, next);

    expect(document.getSelection()?.toString()).toBe(phrase);
    expect(previewPlace(panes.reading, next)).toEqual(mapHeldPlace(BODY, next, place));
    expect(panes.reading.scrollTop).toBe(40);
  });
});
