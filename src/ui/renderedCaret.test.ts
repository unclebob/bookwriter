// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { TreeNode } from "../internals/model";
import { renderSection } from "./preview";
import { applyRenderedInput } from "./renderedEdit";
import { sourceAtPoint } from "./renderedCaret";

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

function mapped(root: HTMLElement, node: Node, offset: number): number {
  const at = sourceAtPoint(root, node, offset);
  if (at == null) throw new Error("point did not map");
  return at;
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
    const from = mapped(root, firstText(para), 0);
    const to = mapped(root, lastText(para), lastText(para).length);
    expect(BODY.slice(from, to)).toBe(DIALOGUE);
    const next = applyRenderedInput(BODY, from, to, { kind: "backspace", word: false });
    expect(next.body).toBe(BODY.replace(DIALOGUE, ""));
  });

  it("maps a double-click on today to that word", () => {
    const root = mount(BODY);
    const text = firstText(paragraph(root, "today"));
    const start = text.data.indexOf("today");
    const from = mapped(root, text, start);
    const to = mapped(root, text, start + "today".length);
    expect(BODY.slice(from, to)).toBe("today");
  });

  it("maps a triple-click paragraph range whose end sits on the next paragraph", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const nextPara = para.nextElementSibling;
    if (!nextPara) throw new Error("missing following paragraph");
    const from = mapped(root, firstText(para), 0);
    const to = mapped(root, nextPara, 0);
    expect(BODY.slice(from, to)).toBe(`${DIALOGUE}\n\n`);
    const deleted = applyRenderedInput(BODY, from, to, { kind: "backspace", word: false });
    expect(deleted.body).toBe(BODY.replace(`${DIALOGUE}\n\n`, ""));
    expect(deleted.body).toContain("He opened his mouth");
    expect(deleted.body).toContain("She went away through the crowd.");
    expect(deleted.body).not.toContain("today");
  });

  it("lets typing or cutting replace that same triple-click range", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const nextPara = para.nextElementSibling!;
    const from = mapped(root, firstText(para), 0);
    const to = mapped(root, nextPara, 0);
    expect(applyRenderedInput(BODY, from, to, { kind: "insert", text: "Wait." }).body).toBe(
      BODY.replace(`${DIALOGUE}\n\n`, "Wait."),
    );
    expect(applyRenderedInput(BODY, from, to, { kind: "cut" }).body).toBe(BODY.replace(`${DIALOGUE}\n\n`, ""));
  });

  it("maps both ends of selectNodeContents on the paragraph", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const from = mapped(root, para, 0);
    const to = mapped(root, para, para.childNodes.length);
    expect(BODY.slice(from, to)).toBe(DIALOGUE);
  });

  it("maps a triple-click on the last paragraph, whose end sits on the section", () => {
    const root = mount(BODY);
    const para = paragraph(root, "crowd");
    const sectionEl = para.parentElement!;
    const index = [...sectionEl.childNodes].indexOf(para);
    const from = mapped(root, firstText(para), 0);
    const to = mapped(root, sectionEl, index + 1);
    expect(BODY.slice(from, to)).toBe("She went away through the crowd.");
    const deleted = applyRenderedInput(BODY, from, to, { kind: "delete", word: false });
    expect(deleted.body).toContain(DIALOGUE);
    expect(deleted.body).not.toContain("She went away");
  });

  it("maps a range that covers two paragraphs", () => {
    const root = mount(BODY);
    const first = paragraph(root, "today");
    const last = paragraph(root, "crowd");
    const from = mapped(root, firstText(first), 0);
    const to = mapped(root, last, last.childNodes.length);
    expect(BODY.slice(from, to)).toBe(`${DIALOGUE}\n\nShe went away through the crowd.`);
  });

  it("does not map the section title or the chapter number", () => {
    const root = mount(BODY, true);
    const title = root.querySelector("h1");
    const number = root.querySelector(".chapter-number");
    if (!title?.firstChild || !number?.firstChild) throw new Error("missing chrome");
    expect(sourceAtPoint(root, title.firstChild, 0)).toBeNull();
    expect(sourceAtPoint(root, number.firstChild, 0)).toBeNull();
    expect(sourceAtPoint(root, title, 0)).toBeNull();
  });

  it("returns null for a missing node, a point outside the pane, and a non-finite offset stays at the start", () => {
    const root = mount(BODY);
    const text = firstText(paragraph(root, "today"));
    expect(sourceAtPoint(root, null, 0)).toBeNull();
    expect(sourceAtPoint(root, document.body, 0)).toBeNull();
    expect(sourceAtPoint(root, text, Number.NaN)).toBe(BODY.indexOf(DIALOGUE));
  });

  it("maps a point on the run element itself and a caret slot", () => {
    const root = mount(BODY);
    const para = paragraph(root, "today");
    const span = para.querySelector("[data-src]");
    if (!(span instanceof HTMLElement)) throw new Error("missing run");
    expect(sourceAtPoint(root, span, 0)).toBe(BODY.indexOf(DIALOGUE));
    expect(sourceAtPoint(root, span, span.childNodes.length)).toBe(BODY.indexOf(DIALOGUE) + DIALOGUE.length);
    const slot = document.createElement("p");
    slot.className = "caret-slot";
    slot.dataset.src = "12";
    slot.append(document.createElement("br"));
    para.after(slot);
    expect(sourceAtPoint(root, slot, 0)).toBe(12);
  });

  it("maps a scene break with no visible run to the surrounding source", () => {
    const body = "Before the break.\n\n---\n\nAfter the break.\n";
    const root = mount(body);
    const rule = root.querySelector("hr");
    if (!rule) throw new Error("missing rule");
    const at = sourceAtPoint(root, rule, 0);
    expect(at).not.toBeNull();
    expect(body.slice(at ?? 0)).toContain("After the break.");
  });

  it("returns null when the section has no visible runs", () => {
    const root = mount("");
    const sectionEl = root.querySelector("section[data-id]");
    if (!sectionEl) throw new Error("missing section");
    expect(sourceAtPoint(root, sectionEl, 0)).toBeNull();
  });

  it("maps a point on the section between paragraphs", () => {
    const root = mount(BODY);
    const sectionEl = root.querySelector("section[data-id]");
    const para = paragraph(root, "today");
    if (!sectionEl) throw new Error("missing section");
    const index = [...sectionEl.childNodes].indexOf(para);
    const at = sourceAtPoint(root, sectionEl, index);
    expect(at).toBe(BODY.indexOf(DIALOGUE));
  });
});
