// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { TreeNode } from "../internals/model";
import { renderGroup, renderSection } from "./preview";
import { applyRenderedInput } from "./renderedEdit";
import { rangeForEdit, selectionOffsets, sourceAtPoint } from "./renderedCaret";

const DIALOGUE = `"I'm not asking you to answer today. Think it over."`;

function section(body: string): TreeNode {
  return {
    kind: "section",
    header: { id: "crowd", title: "The Crowd", synopsis: "", status: "draft", role: "body", unit: "chapter" },
    body,
    prefix: "010",
    slug: "crowd",
    dir: "",
    entryName: "010-crowd.md",
    children: [],
  };
}

function mount(body: string, chapter = false): HTMLElement {
  const node = section(body);
  const rendered = renderSection(node, [], chapter ? { unit: "chapter", number: 1 } : undefined);
  const root = document.createElement("article");
  root.innerHTML = rendered.html;
  document.body.replaceChildren(root);
  return root;
}

function paragraph(root: HTMLElement, snippet: string): HTMLParagraphElement {
  const found = [...root.querySelectorAll("p[data-line]")].find((node) => node.textContent?.includes(snippet));
  if (!(found instanceof HTMLParagraphElement)) throw new Error(`no paragraph containing ${snippet}`);
  return found;
}

function firstText(node: Node): Text {
  const walker = node.ownerDocument!.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const text = walker.nextNode();
  if (!(text instanceof Text)) throw new Error("no text");
  return text;
}

function lastText(node: Node): Text {
  const walker = node.ownerDocument!.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  let next = walker.nextNode();
  while (next) {
    if (next instanceof Text) last = next;
    next = walker.nextNode();
  }
  if (!last) throw new Error("no text");
  return last;
}

function mapped(root: HTMLElement, body: string, node: Node, offset: number): number {
  const at = sourceAtPoint(root, node, offset, body);
  if (at == null) throw new Error("point did not map");
  return at;
}

function selectTriple(root: HTMLElement, block: Element): Selection {
  const next = block.nextElementSibling;
  const selection = root.ownerDocument!.getSelection()!;
  const range = root.ownerDocument!.createRange();
  const text = firstText(block);
  range.setStart(text, 0);
  if (next) range.setEnd(next, 0);
  else range.setEnd(block, block.childNodes.length);
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function edit(root: HTMLElement, body: string, block: Element, kind: "backspace" | "cut" | "insert", text = ""): string {
  const selection = selectTriple(root, block);
  const offsets = selectionOffsets(root, selection, body);
  if (!offsets) throw new Error("selection did not map");
  const range = rangeForEdit(body, offsets.from, offsets.to, kind);
  const input = kind === "insert" ? { kind, text } : { kind, word: false };
  return applyRenderedInput(body, range.from, range.to, input as { kind: "backspace"; word: boolean }).body;
}

const BODY = [
  "He opened his mouth and found that nothing was in it.",
  "",
  DIALOGUE,
  "",
  "She went away through the crowd.",
  "",
].join("\n");

describe("rendered caret mapping", () => {
  it("maps a drag selection that stays on the paragraph text", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const from = mapped(root, BODY, firstText(para), 0);
    const to = mapped(root, BODY, lastText(para), lastText(para).length);
    expect(BODY.slice(from, to)).toBe(DIALOGUE);
    const next = applyRenderedInput(BODY, from, to, { kind: "backspace", word: false });
    expect(next.body).toBe(BODY.replace(DIALOGUE, ""));
  });

  it("maps a double-click on today to that word", () => {
    const root = mount(BODY);
    const text = firstText(paragraph(root, "today"));
    const start = text.data.indexOf("today");
    const from = mapped(root, BODY, text, start);
    const to = mapped(root, BODY, text, start + "today".length);
    expect(BODY.slice(from, to)).toBe("today");
  });

  it("deletes a triple-clicked paragraph and one separator", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const next = edit(root, BODY, para, "backspace");
    expect(next).toBe(BODY.replace(`${DIALOGUE}\n\n`, ""));
    expect(next).toContain("He opened his mouth");
    expect(next).toContain("She went away through the crowd.");
  });

  it("replaces a triple-clicked paragraph and keeps the break", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    expect(edit(root, BODY, para, "insert", "Wait.")).toBe(BODY.replace(DIALOGUE, "Wait."));
    expect(edit(root, BODY, para, "cut")).toBe(BODY.replace(`${DIALOGUE}\n\n`, ""));
  });

  it("maps both ends of selectNodeContents on the paragraph", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const from = mapped(root, BODY, para, 0);
    const to = mapped(root, BODY, para, para.childNodes.length);
    expect(BODY.slice(from, to)).toBe(`${DIALOGUE}\n`);
  });

  it("does not map the section title or the chapter number", () => {
    const root = mount(BODY, true);
    const title = root.querySelector("h1");
    const number = root.querySelector(".chapter-number");
    if (!title?.firstChild || !number?.firstChild) throw new Error("missing chrome");
    expect(sourceAtPoint(root, title.firstChild, 0, BODY)).toBeNull();
    expect(sourceAtPoint(root, number.firstChild, 0, BODY)).toBeNull();
    expect(sourceAtPoint(root, title, 0, BODY)).toBeNull();
  });

  it("returns null for a missing node, a point outside the pane, and a non-finite offset stays at the start", () => {
    const root = mount(BODY);
    const text = firstText(paragraph(root, "today"));
    expect(sourceAtPoint(root, null, 0, BODY)).toBeNull();
    expect(sourceAtPoint(root, document.body, 0, BODY)).toBeNull();
    expect(sourceAtPoint(root, root, 0, BODY)).toBeNull();
    expect(sourceAtPoint(root, text, Number.NaN, BODY)).toBe(BODY.indexOf(DIALOGUE));
  });

  it("maps a point on the run element itself and a caret slot", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const span = para.querySelector("[data-src]");
    if (!(span instanceof HTMLElement)) throw new Error("missing run");
    expect(sourceAtPoint(root, span, 0, BODY)).toBe(BODY.indexOf(DIALOGUE));
    expect(sourceAtPoint(root, span, span.childNodes.length, BODY)).toBe(BODY.indexOf(DIALOGUE) + DIALOGUE.length);
    const slot = document.createElement("p");
    slot.className = "caret-slot";
    slot.dataset.src = "12";
    slot.append(document.createElement("br"));
    para.after(slot);
    expect(sourceAtPoint(root, slot, 0, BODY)).toBe(12);
  });

  it("returns null when the section has no visible runs", () => {
    const root = mount("");
    const sectionEl = root.querySelector("section[data-id]");
    if (!sectionEl) throw new Error("missing section");
    expect(sourceAtPoint(root, sectionEl, 0, "")).toBeNull();
  });
});

describe("triple-click keeps neighboring source", () => {
  it("keeps a scene break after the selected paragraph", () => {
    const body = "Selected before a scene break.\n\n---\n\nAfter the scene break.\n";
    const root = mount(body);
    const para = paragraph(root, "scene break");
    const next = edit(root, body, para, "backspace");
    expect(next).toContain("---");
    expect(next).toContain("After the scene break.");
    expect(next).not.toContain("Selected before a scene break.");
  });

  it("maps an image-only paragraph to its source line", () => {
    const body = "Selected before an image.\n\n![Bridge](images/bridge.jpg){width=30%}\n\nAfter the image.\n";
    const root = mount(body);
    const image = root.querySelector("img")?.closest("p");
    if (!image) throw new Error("missing image paragraph");
    expect(sourceAtPoint(root, image, 0, body)).toBe(body.indexOf("![Bridge]"));
    expect(sourceAtPoint(root, image, image.childNodes.length, body)).toBe(body.indexOf("![Bridge]") + "![Bridge](images/bridge.jpg){width=30%}\n".length);
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(image, 0);
    range.setEnd(image, image.childNodes.length);
    selection.removeAllRanges();
    selection.addRange(range);
    const offsets = selectionOffsets(root, selection, body);
    expect(body.slice(offsets!.from, offsets!.to)).toContain("![Bridge]");
  });

  it("deletes the paragraph before an image and keeps the image", () => {
    const body = "Selected before an image.\n\n![Bridge](images/bridge.jpg){width=30%}\n\nAfter the image.\n";
    const root = mount(body);
    const para = paragraph(root, "before an image");
    const next = edit(root, body, para, "backspace");
    expect(next).toContain("![Bridge](images/bridge.jpg){width=30%}");
    expect(next).toContain("After the image.");
    expect(next).not.toContain("Selected before an image.");
  });

  it("keeps markup that starts the following paragraph, heading, list, quote, or link", () => {
    const body = [
      "Selected before italic.",
      "",
      "*italic* starts the next paragraph.",
      "",
      "Selected before bold.",
      "",
      "**bold** starts the next paragraph.",
      "",
      "Selected before a heading.",
      "",
      "## Next heading",
      "",
      "Selected before a list.",
      "",
      "- item one",
      "",
      "Selected before a quote.",
      "",
      "> quoted line",
      "",
      "Selected before a link.",
      "",
      "[linked](https://example.com) starts the next paragraph.",
      "",
    ].join("\n");
    const check = (snippet: string, kept: string) => {
      const root = mount(body);
      expect(edit(root, body, paragraph(root, snippet), "backspace")).toContain(kept);
    };
    check("before italic", "*italic* starts the next paragraph.");
    check("before bold", "**bold** starts the next paragraph.");
    check("before a heading", "## Next heading");
    check("before a list", "- item one");
    check("before a quote", "> quoted line");
    check("before a link", "[linked](https://example.com) starts the next paragraph.");
  });

  it("removes markup around a selected italic, bold, or heading block", () => {
    const body = "*Selected italic paragraph.*\n\n**Selected bold paragraph.**\n\n## Selected heading\n\nAfter.\n";
    const root = mount(body);
    const italic = edit(root, body, paragraph(root, "Selected italic"), "backspace");
    const em = root.querySelector("em");
    if (!em) throw new Error("missing em");
    expect(sourceAtPoint(root, em, 0, body)).toBe(body.indexOf("*Selected"));
    expect(italic).not.toContain("Selected italic paragraph");
    expect(italic).toContain("**Selected bold paragraph.**");
    const boldRoot = mount(body);
    const bold = edit(boldRoot, body, paragraph(boldRoot, "Selected bold"), "backspace");
    expect(bold).toContain("*Selected italic paragraph.*");
    expect(bold).not.toContain("**Selected bold paragraph.**");
    const headRoot = mount(body);
    const heading = [...headRoot.querySelectorAll("h2, h3, h4")].find((node) => node.textContent?.includes("Selected heading"));
    if (!heading) throw new Error("missing heading");
    const headed = edit(headRoot, body, heading, "backspace");
    expect(headed).not.toContain("## Selected heading");
    expect(headed).not.toMatch(/^## /m);
    expect(headed).toContain("After.");
  });

  it("clamps a reading selection that ends at the next section title", () => {
    const alphaBody = "Last paragraph of alpha section.\n\nSecond paragraph of alpha.\n";
    const alpha: TreeNode = {
      ...section(alphaBody),
      header: { id: "alpha", title: "Alpha", synopsis: "", status: "draft", role: "body", unit: "text" },
    };
    const beta: TreeNode = {
      ...section("First paragraph of beta section.\n"),
      header: { id: "beta", title: "Beta", synopsis: "", status: "draft", role: "body", unit: "text" },
    };
    const group: TreeNode = {
      kind: "group",
      header: { id: "group", title: "Group", synopsis: "", status: "draft", role: "body", unit: "chapter" },
      body: "Group opener.\n",
      prefix: "020",
      slug: "group",
      dir: "",
      entryName: "_index.md",
      children: [alpha, beta],
    };
    const root = document.createElement("article");
    root.innerHTML = renderGroup(group).html;
    document.body.replaceChildren(root);
    const para = [...root.querySelectorAll("section[data-id='alpha'] p[data-line]")].find((node) =>
      node.textContent?.includes("Second paragraph"),
    );
    const betaTitle = root.querySelector("section[data-id='beta'] h1, section[data-id='beta'] h2, section[data-id='beta'] h3");
    if (!para || !betaTitle?.firstChild) throw new Error("missing reading nodes");
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(firstText(para), 0);
    range.setEnd(betaTitle.firstChild, 0);
    selection.removeAllRanges();
    selection.addRange(range);
    const offsets = selectionOffsets(root, selection, alphaBody);
    expect(offsets?.to).toBe(alphaBody.length);
    expect(alphaBody.slice(offsets!.from, offsets!.to)).toContain("Second paragraph of alpha.");
    expect(alphaBody.slice(offsets!.from, offsets!.to)).not.toContain("Last paragraph");
  });

  it("maps a backward selection and a collapsed caret without expanding the block", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const text = firstText(para);
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(text, 2);
    range.setEnd(text, 6);
    selection.removeAllRanges();
    selection.addRange(range);
    selection.setBaseAndExtent(text, 6, text, 2);
    const backward = selectionOffsets(root, selection, BODY);
    expect(BODY.slice(backward!.from, backward!.to)).toBe(DIALOGUE.slice(2, 6));
    expect(backward!.anchor).toBe(backward!.to);
    expect(backward!.head).toBe(backward!.from);
    selection.collapse(text, 0);
    const caret = selectionOffsets(root, selection, BODY);
    expect(caret).toEqual({ from: BODY.indexOf(DIALOGUE), to: BODY.indexOf(DIALOGUE), anchor: BODY.indexOf(DIALOGUE), head: BODY.indexOf(DIALOGUE) });
  });

  it("maps a point on the section before a paragraph to that paragraph", () => {
    const root = mount(BODY);
    const sectionEl = root.querySelector("section[data-id]");
    const para = paragraph(root, "today");
    if (!sectionEl) throw new Error("missing section");
    const index = [...sectionEl.childNodes].indexOf(para);
    expect(sourceAtPoint(root, sectionEl, index, BODY)).toBe(BODY.indexOf(DIALOGUE));
    expect(sourceAtPoint(root, sectionEl, sectionEl.childNodes.length, BODY)).toBe(BODY.length);
  });

  it("maps a point between two runs to that boundary, not the end of the block", () => {
    const body = "Hello **bold** world.\n";
    const root = mount(body);
    const para = paragraph(root, "Hello");
    const strong = para.querySelector("strong");
    if (!strong) throw new Error("missing strong");
    const at = mapped(root, body, strong, 0);
    expect(body.slice(0, at)).toBe("Hello **");
    expect(at).toBeLessThan(body.indexOf("world"));
    const tail = lastText(para);
    expect(sourceAtPoint(root, tail, tail.length, body)).toBe(body.indexOf("world.") + "world.".length);
  });
});

describe("reading view and hidden source", () => {
  it("refuses a drag that ends inside the next section's text", () => {
    const alphaBody = "Alpha paragraph stays.\n";
    const root = readingRoot(alphaBody, "Beta paragraph stays.\n");
    const alphaText = firstText(root.querySelector("section[data-id='alpha'] p[data-line]")!);
    const betaText = firstText(root.querySelector("section[data-id='beta'] p[data-line]")!);
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(alphaText, 0);
    range.setEnd(betaText, 4);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selectionOffsets(root, selection, alphaBody)).toBeNull();
  });

  it("keeps a hidden footnote definition between two paragraphs", () => {
    const body = "Para one.\n\n[^1]: hidden note\n\nPara two.\n";
    const root = mount(body);
    const para = paragraph(root, "Para one");
    const offsets = selectionOffsets(root, selectTriple(root, para), body);
    expect(offsets?.to).toBe(body.indexOf("[^1]"));
    const next = edit(root, body, para, "backspace");
    expect(next).toContain("[^1]: hidden note");
    expect(next).toContain("Para two.");
    expect(next).not.toContain("Para one.");
  });

  it("does not expand a partial selection just because its text repeats the block", () => {
    const body = "No.\n\nHe said No. twice.\n";
    const root = mount(body);
    const second = paragraph(root, "twice");
    const text = firstText(second);
    const start = text.data.indexOf("No.");
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + 3);
    selection.removeAllRanges();
    selection.addRange(range);
    const offsets = selectionOffsets(root, selection, body);
    expect(body.slice(offsets!.from, offsets!.to)).toBe("No.");
    expect(offsets!.from).toBe(body.indexOf("He said No.") + "He said ".length);
  });

  it("deletes a triple-clicked list item and a quoted paragraph without the markers of the next block", () => {
    const list = "- item one\n- item two\n";
    const listRoot = mount(list);
    const item = [...listRoot.querySelectorAll("li")].find((node) => node.textContent?.includes("item one"));
    if (!item) throw new Error("missing item");
    const afterItem = edit(listRoot, list, item, "backspace");
    expect(afterItem).toContain("- item two");
    expect(afterItem).not.toContain("item one");

    const quote = "> quoted line\n>\n> second line\n";
    const quoteRoot = mount(quote);
    const quoted = paragraph(quoteRoot, "quoted line");
    const afterQuote = edit(quoteRoot, quote, quoted, "backspace");
    expect(afterQuote).toContain("> second line");
    expect(afterQuote).not.toContain("quoted line");
  });

  it("pastes over a triple-clicked paragraph and keeps the break", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    expect(edit(root, BODY, para, "insert", "Pasted.")).toBe(BODY.replace(DIALOGUE, "Pasted."));
  });

  it("keeps a link reference definition that the preview does not show", () => {
    const body = "Para one.\n\n[ref]: http://example.com\n\nPara two.\n";
    const root = mount(body);
    const next = edit(root, body, paragraph(root, "Para one"), "backspace");
    expect(next).toContain("[ref]: http://example.com");
    expect(next).toContain("Para two.");
    expect(next).not.toContain("Para one.");
  });

  it("leaves a visible HTML comment when the paragraph before it is deleted", () => {
    const body = "Para one.\n\n<!-- hidden comment -->\n\nPara two.\n";
    const root = mount(body);
    const next = edit(root, body, paragraph(root, "Para one"), "backspace");
    expect(next).toContain("<!-- hidden comment -->");
    expect(next).toContain("Para two.");
  });

  it("clamps a triple-click that ends at the first paragraph of an untitled next section", () => {
    const alphaBody = "Last paragraph of alpha section.\n";
    const root = readingRoot(alphaBody, "First paragraph of beta section.\n");
    const beta = root.querySelector("section[data-id='beta']");
    const title = beta?.querySelector("h1, h2, h3");
    title?.remove();
    const para = root.querySelector("section[data-id='alpha'] p[data-line]");
    const betaText = firstText(root.querySelector("section[data-id='beta'] p[data-line]")!);
    if (!para) throw new Error("missing alpha paragraph");
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(firstText(para), 0);
    range.setEnd(betaText, 0);
    selection.removeAllRanges();
    selection.addRange(range);
    const offsets = selectionOffsets(root, selection, alphaBody);
    expect(offsets?.from).toBe(0);
    expect(offsets?.to).toBe(alphaBody.length);
  });

  it("orders a backward insert so the paragraph break stays", () => {
    const body = "Keep me.\n\n";
    expect(rangeForEdit(body, body.length, 0, "insert")).toEqual({ from: 0, to: "Keep me.".length });
    expect(rangeForEdit(body, body.length, 0, "backspace")).toEqual({ from: 0, to: body.length });
  });

  it("replaces a triple-clicked paragraph with a paragraph break and keeps the next paragraph", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const next = edit(root, BODY, para, "insert", "\n\n");
    expect(next).toContain("She went away through the crowd.");
    expect(next).not.toContain("today");
    expect(next.indexOf("She went away")).toBeGreaterThan(next.indexOf("He opened"));
  });
});

describe("caret mapping edges", () => {
  it("returns null when only one end of the selection maps", () => {
    const root = mount(BODY);
    const text = firstText(paragraph(root, "today"));
    const title = root.querySelector("h1");
    if (!title?.firstChild) throw new Error("missing title");
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(title.firstChild, 0);
    range.setEnd(text, 0);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selectionOffsets(root, selection, BODY)).toBeNull();
  });

  it("keeps anchor and head in the direction of a forward selection", () => {
    const root = mount(BODY);
    const text = firstText(paragraph(root, "today"));
    const selection = root.ownerDocument!.getSelection()!;
    selection.setBaseAndExtent(text, 2, text, 6);
    const offsets = selectionOffsets(root, selection, BODY);
    expect(offsets?.anchor).toBe(offsets?.from);
    expect(offsets?.head).toBe(offsets?.to);
  });

  it("returns null when the selection leaves every section", () => {
    const root = mount(BODY);
    const text = firstText(paragraph(root, "today"));
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(text, 0);
    const stray = document.createElement("span");
    stray.dataset.src = "0";
    stray.textContent = "stray";
    root.append(stray);
    range.setEnd(stray.firstChild!, 0);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selectionOffsets(root, selection, BODY)).toBeNull();
    const outside = document.createElement("article");
    expect(selectionOffsets(outside, selection, BODY)).toBeNull();
  });

  it("clamps a reading selection that ends on the next section element", () => {
    const alphaBody = "Last paragraph of alpha section.\n";
    const root = readingRoot(alphaBody, "First paragraph of beta section.\n");
    const para = root.querySelector("section[data-id='alpha'] p[data-line]");
    const beta = root.querySelector("section[data-id='beta']");
    if (!para || !beta) throw new Error("missing reading nodes");
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(firstText(para), 0);
    range.setEnd(beta, 0);
    selection.removeAllRanges();
    selection.addRange(range);
    const offsets = selectionOffsets(root, selection, alphaBody);
    expect(offsets?.to).toBe(alphaBody.length);
  });

  it("does not expand a selection that ends on the paragraph before its text ends", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(firstText(para), 0);
    range.setEnd(para, 0);
    selection.removeAllRanges();
    selection.addRange(range);
    const offsets = selectionOffsets(root, selection, BODY);
    expect(offsets?.from).toBe(offsets?.to);
  });

  it("expands a selection that starts on the paragraph element", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const next = para.nextElementSibling;
    if (!next) throw new Error("missing next paragraph");
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(para, 0);
    range.setEnd(next, 0);
    selection.removeAllRanges();
    selection.addRange(range);
    const offsets = selectionOffsets(root, selection, BODY);
    expect(BODY.slice(offsets!.from, offsets!.to)).toBe(`${DIALOGUE}\n\n`);
  });

  it("maps italic text after its opening marker, and the end of that text before the line end", () => {
    const body = "*Selected italic paragraph.*\n\nAfter.\n";
    const root = mount(body);
    const para = paragraph(root, "Selected italic");
    const text = firstText(para);
    expect(sourceAtPoint(root, text, 0, body)).toBe(body.indexOf("Selected"));
    expect(sourceAtPoint(root, text, 1, body)).toBe(body.indexOf("Selected") + 1);
    expect(sourceAtPoint(root, text, text.length, body)).toBe(body.indexOf(".*") + 1);
    const span = para.querySelector("[data-src]");
    if (!span) throw new Error("missing run");
    expect(sourceAtPoint(root, para, para.childNodes.length, body)).toBe(body.indexOf("\n") + 1);
    expect(sourceAtPoint(root, span, span.childNodes.length, body)).toBe(body.indexOf(".*") + 1);
  });

  it("maps an image paragraph that has no text runs", () => {
    const body = "![Bridge](images/bridge.jpg)\n\nAfter.\n";
    const root = mount(body);
    const image = root.querySelector("p[data-line] img");
    const para = image?.parentElement;
    if (!para) throw new Error("missing image paragraph");
    expect(sourceAtPoint(root, para, 0, body)).toBe(0);
    expect(sourceAtPoint(root, para, para.childNodes.length, body)).toBe(body.indexOf("\n") + 1);
    expect(sourceAtPoint(root, image, 0, body)).toBe(0);
  });

  it("maps a point after the last run to the end of that run", () => {
    const body = "Hello **bold** world.\n";
    const root = mount(body);
    const para = paragraph(root, "Hello");
    const last = para.lastElementChild;
    if (!last) throw new Error("missing last run");
    const after = [...para.childNodes].indexOf(last) + 1;
    expect(sourceAtPoint(root, para, after, body)).toBe(body.indexOf("\n") + 1);
    para.append(document.createComment("tail"));
    expect(sourceAtPoint(root, para, para.childNodes.length - 1, body)).toBe(body.indexOf("\n") + 1);
    const text = firstText(para);
    const at = Math.min(text.length, para.childNodes.length);
    expect(sourceAtPoint(root, text, at, body)).toBe(body.indexOf("Hello") + at);
  });

  it("refuses a cross-section selection that starts on the section element", () => {
    const alphaBody = "Last paragraph of alpha section.\n";
    const root = readingRoot(alphaBody, "First paragraph of beta section.\n");
    const alpha = root.querySelector("section[data-id='alpha']");
    if (!alpha) throw new Error("missing alpha");
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    const beta = root.querySelector("section[data-id='beta']");
    if (!beta) throw new Error("missing beta");
    range.setStart(alpha, 0);
    range.setEnd(beta, 0);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selectionOffsets(root, selection, alphaBody)).toBeNull();
  });

  it("maps a selection that starts on the section element", () => {
    const root = mount(BODY);
    const sectionEl = root.querySelector("section[data-id]");
    const para = paragraph(root, "today");
    if (!sectionEl) throw new Error("missing section");
    const index = [...sectionEl.childNodes].indexOf(para);
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(sectionEl, index);
    range.setEnd(firstText(para), 4);
    selection.removeAllRanges();
    selection.addRange(range);
    const offsets = selectionOffsets(root, selection, BODY);
    expect(BODY.slice(offsets!.from, offsets!.to)).toBe(DIALOGUE.slice(0, 4));
  });

  it("does not expand a selection that leaves one character of the block", () => {
    const body = "No.\n\nHe said No. twice.\n";
    const root = mount(body);
    const para = paragraph(root, "No.");
    const text = firstText(para);
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(text, 0);
    range.setEnd(text, text.length - 1);
    selection.removeAllRanges();
    selection.addRange(range);
    const offsets = selectionOffsets(root, selection, body);
    expect(body.slice(offsets!.from, offsets!.to)).toBe("No");
  });

  it("counts source lines from the start of the body", () => {
    const body = "\nOnly paragraph.\n\nNext paragraph.\n";
    const root = mount(body);
    const para = paragraph(root, "Only paragraph");
    const offsets = selectionOffsets(root, selectTriple(root, para), body);
    expect(offsets?.from).toBe(body.indexOf("Only"));
    expect(offsets?.to).toBe(body.indexOf("Next"));
  });

  it("consumes a trailing blank line and stops at the end of the body", () => {
    const body = "Only paragraph.";
    const root = mount(body);
    const para = paragraph(root, "Only paragraph");
    const selection = selectTriple(root, para);
    const offsets = selectionOffsets(root, selection, body);
    expect(offsets?.to).toBe(body.length);
    const spaced = "Only paragraph.\n\n";
    const spacedRoot = mount(spaced);
    const spacedOffsets = selectionOffsets(spacedRoot, selectTriple(spacedRoot, paragraph(spacedRoot, "Only paragraph")), spaced);
    expect(spacedOffsets?.to).toBe(spaced.length);
  });
});

describe("multi-block drag and collapsed carets", () => {
  const THREE = "Paragraph one.\n\nParagraph two.\n\nParagraph three.\n";

  it("deletes from the start of the first paragraph through the third", () => {
    const root = mount(THREE);
    const selection = drag(root, paragraph(root, "Paragraph one"), 0, lastText(paragraph(root, "Paragraph three")), lastText(paragraph(root, "Paragraph three")).length);
    const offsets = selectionOffsets(root, selection, THREE);
    expect(THREE.slice(offsets!.from, offsets!.to)).toContain("Paragraph one.");
    expect(THREE.slice(offsets!.from, offsets!.to)).toContain("Paragraph two.");
    expect(THREE.slice(offsets!.from, offsets!.to)).toContain("Paragraph three.");
  });

  it("keeps a drag that starts in paragraph one and ends inside paragraph two", () => {
    const root = mount(THREE);
    const second = lastText(paragraph(root, "Paragraph two"));
    const selection = drag(root, paragraph(root, "Paragraph one"), 0, second, 4);
    const offsets = selectionOffsets(root, selection, THREE);
    const slice = THREE.slice(offsets!.from, offsets!.to);
    expect(slice).toContain("Paragraph one.");
    expect(slice).toContain("Para");
    expect(slice).not.toContain("Paragraph three.");
    expect(offsets!.to).toBeGreaterThan(THREE.indexOf("Paragraph two."));
  });

  it("triple-clicking the second paragraph leaves the first and the third", () => {
    const root = mount(THREE);
    const next = edit(root, THREE, paragraph(root, "Paragraph two"), "backspace");
    expect(next).toContain("Paragraph one.");
    expect(next).not.toContain("Paragraph two.");
    expect(next).toContain("Paragraph three.");
    const hidden = "Paragraph one.\n\nParagraph two.\n\n[^1]: hidden note\n\nParagraph three.\n";
    const hiddenRoot = mount(hidden);
    const kept = edit(hiddenRoot, hidden, paragraph(hiddenRoot, "Paragraph two"), "backspace");
    expect(kept).toContain("Paragraph one.");
    expect(kept).toContain("[^1]: hidden note");
    expect(kept).toContain("Paragraph three.");
    expect(kept).not.toContain("Paragraph two.");
  });

  it("stops a drag that ends at the start of the third paragraph", () => {
    const root = mount(THREE);
    const third = paragraph(root, "Paragraph three");
    const selection = drag(root, paragraph(root, "Paragraph one"), 0, firstText(third), 0);
    const offsets = selectionOffsets(root, selection, THREE);
    const slice = THREE.slice(offsets!.from, offsets!.to);
    expect(slice).toContain("Paragraph one.");
    expect(slice).toContain("Paragraph two.");
    expect(slice).not.toContain("Paragraph three.");
  });

  it("does not expand a collapsed caret on an image-only paragraph", () => {
    const body = "![Bridge](images/bridge.jpg)\n\nAfter.\n";
    const root = mount(body);
    const para = root.querySelector("p[data-line]")!;
    const selection = root.ownerDocument!.getSelection()!;
    selection.collapse(para, 0);
    const offsets = selectionOffsets(root, selection, body);
    expect(offsets?.from).toBe(offsets?.to);
    const range = rangeForEdit(body, offsets!.from, offsets!.to, "insert");
    const next = applyRenderedInput(body, range.from, range.to, { kind: "insert", text: "Hi" });
    expect(next.body).toContain("![Bridge](images/bridge.jpg)");
  });

  it("does not expand a collapsed caret in a slot inside a block", () => {
    const body = "Hello.\n";
    const root = mount(body);
    const para = paragraph(root, "Hello");
    const slot = document.createElement("span");
    slot.className = "caret-slot";
    slot.dataset.src = "6";
    slot.append(document.createElement("br"));
    para.append(slot);
    const selection = root.ownerDocument!.getSelection()!;
    selection.collapse(slot, 0);
    const offsets = selectionOffsets(root, selection, body);
    expect(offsets).toEqual({ from: 6, to: 6, anchor: 6, head: 6 });
    const next = applyRenderedInput(body, offsets!.from, offsets!.to, { kind: "insert", text: "!" });
    expect(next.body).toContain("Hello.");
  });

  it("keeps hidden source after the last paragraph of a section", () => {
    const alphaBody = "Last paragraph of alpha section.\n\n[^1]: hidden note\n";
    const root = readingRoot(alphaBody, "First paragraph of beta section.\n");
    const para = root.querySelector("section[data-id='alpha'] p[data-line]");
    const beta = root.querySelector("section[data-id='beta']");
    if (!para || !beta) throw new Error("missing reading nodes");
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(firstText(para), 0);
    range.setEnd(beta, 0);
    selection.removeAllRanges();
    selection.addRange(range);
    const offsets = selectionOffsets(root, selection, alphaBody);
    expect(alphaBody.slice(offsets!.from, offsets!.to)).not.toContain("[^1]");
    expect(offsets?.to).toBe(alphaBody.indexOf("[^1]"));
  });

  it("refuses a selection that spans an intermediate section", () => {
    const alphaBody = "Alpha paragraph stays.\n";
    const root = threeSectionRoot(alphaBody, "Beta paragraph stays.\n", "Gamma paragraph stays.\n");
    const alphaText = firstText(root.querySelector("section[data-id='alpha'] p[data-line]")!);
    const gamma = root.querySelector("section[data-id='gamma']")!;
    const selection = root.ownerDocument!.getSelection()!;
    const range = root.ownerDocument!.createRange();
    range.setStart(alphaText, 0);
    range.setEnd(gamma, 0);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selectionOffsets(root, selection, alphaBody)).toBeNull();
  });
});

function drag(root: HTMLElement, startBlock: Element, startOffset: number, endNode: Node, endOffset: number): Selection {
  const selection = root.ownerDocument!.getSelection()!;
  const range = root.ownerDocument!.createRange();
  range.setStart(firstText(startBlock), startOffset);
  range.setEnd(endNode, endOffset);
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function threeSectionRoot(alphaBody: string, betaBody: string, gammaBody: string): HTMLElement {
  const child = (id: string, title: string, body: string): TreeNode => ({
    ...section(body),
    header: { id, title, synopsis: "", status: "draft", role: "body", unit: "text" },
  });
  const group: TreeNode = {
    kind: "group",
    header: { id: "group", title: "Group", synopsis: "", status: "draft", role: "body", unit: "chapter" },
    body: "",
    prefix: "020",
    slug: "group",
    dir: "",
    entryName: "_index.md",
    children: [child("alpha", "Alpha", alphaBody), child("beta", "Beta", betaBody), child("gamma", "Gamma", gammaBody)],
  };
  const root = document.createElement("article");
  root.innerHTML = renderGroup(group).html;
  document.body.replaceChildren(root);
  return root;
}

function readingRoot(alphaBody: string, betaBody: string): HTMLElement {
  const alpha: TreeNode = {
    ...section(alphaBody),
    header: { id: "alpha", title: "Alpha", synopsis: "", status: "draft", role: "body", unit: "text" },
  };
  const beta: TreeNode = {
    ...section(betaBody),
    header: { id: "beta", title: "Beta", synopsis: "", status: "draft", role: "body", unit: "text" },
  };
  const group: TreeNode = {
    kind: "group",
    header: { id: "group", title: "Group", synopsis: "", status: "draft", role: "body", unit: "chapter" },
    body: "",
    prefix: "020",
    slug: "group",
    dir: "",
    entryName: "_index.md",
    children: [alpha, beta],
  };
  const root = document.createElement("article");
  root.innerHTML = renderGroup(group).html;
  document.body.replaceChildren(root);
  return root;
}
