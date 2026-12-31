import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeJpeg, makePng } from "../imageFixtures";
import { exportChapter } from "./export";
import { chapterPdf, exportPdf, exportPdfWithPictures, expandTabs, loadPictures, markdownToPdf, pictureSources } from "./pdf";
import { nodeFs } from "../nodeFs";
import type { TreeNode } from "../internals/model";

function node(
  kind: TreeNode["kind"],
  header: Partial<TreeNode["header"]> & { id: string; title: string },
  body: string,
  children: TreeNode[] = [],
): TreeNode {
  return {
    kind,
    header: { synopsis: "", status: "draft", role: "body", ...header },
    body,
    prefix: "010",
    slug: header.id,
    dir: "",
    entryName: "",
    children,
  };
}

const book = [
  node("section", { id: "preface", title: "Preface", role: "front" }, "The preface body.\n"),
  node("group", { id: "one", title: "Chapter One", unit: "chapter" }, "Opener with *emphasis* and `code`.\n", [
    node("section", { id: "inward", title: "Inward" }, "Text.[^1]\n\n- first\n- second\n\n```ts\nconst a = (1);\n```\n\n[^1]: A note.\n"),
  ]),
  node("section", { id: "trash", title: "Trash" }, "Never exported.\n"),
];

describe("pdf export", () => {
  it("writes a well-formed PDF document", () => {
    const result = exportPdf(book, "My Book");
    expect(result.pdf.startsWith("%PDF-1.4\n")).toBe(true);
    expect(result.pdf.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(result.pages).toBe(2);
    expect(result.pdf).toContain("/Count 2");
    expect(result.pdf).toContain("(My Book)");
    const startxref = Number(/startxref\n(\d+)\n/.exec(result.pdf)![1]);
    expect(result.pdf.slice(startxref, startxref + 4)).toBe("xref");
    // Every xref offset points at its object.
    const entries = [...result.pdf.matchAll(/^(\d{10}) 00000 n $/gm)];
    entries.forEach((entry, index) => {
      const at = Number(entry[1]);
      expect(result.pdf.slice(at, at + `${index + 1} 0 obj`.length)).toBe(`${index + 1} 0 obj`);
    });
    const size = Number(/\/Size (\d+)/.exec(result.pdf)![1]);
    expect(entries).toHaveLength(size - 1);
    expect(result.pdf).not.toContain("undefined");
  });

  it("draws a directory tree and a dash rule instead of question marks", () => {
    const result = markdownToPdf(
      ["```", "HTW/", "  ├── .gitignore", "  │   └── Cave.java", "  └ missing", "────────", "\u2571\u2572\u2573\u253c\u257f", "```", ""].join("\n"),
    );
    expect(result.pdf).toContain("HTW/");
    expect(result.pdf).toContain("|-- .gitignore");
    expect(result.pdf).toContain("|   `-- Cave.java");
    expect(result.pdf).toContain("` missing");
    expect(result.pdf).toContain("--------");
    expect(shown(result.pdf).some((piece) => piece.text.includes("/\\x+"))).toBe(true);
    expect(result.pdf).not.toContain("?");
    expect(result.warnings.some((warning) => warning.includes("cannot be shown"))).toBe(false);
  });

  it("draws pi, a raised six, and the transcript marks", () => {
    const prose = markdownToPdf("the digit of \u03c0 is in 10\u00b9\u2076.\n");
    expect(prose.pdf).toContain("/Symbol");
    expect(prose.pdf).toContain("/F6");
    expect(prose.pdf).toContain("(6)");
    expect(prose.pdf).toMatch(/Ts \(6\) Tj/);
    expect(prose.warnings.some((warning) => warning.includes("cannot be shown"))).toBe(false);

    const code = markdownToPdf(["```", "\u276f ask", "\u23fa answer", "  \u23bf  Done", "(1\u2212cov)", "```", ""].join("\n"));
    expect(code.pdf).toContain("\\233 ask");
    expect(code.pdf).toContain("\\225 answer");
    expect(code.pdf).toContain("`  Done");
    expect(code.pdf).toContain("1-cov");
    expect(code.pdf).not.toContain("?");
    expect(code.warnings.some((warning) => warning.includes("cannot be shown"))).toBe(false);
  });

  it("draws a greater-than-or-equal and keeps a non-breaking hyphen", () => {
    const result = markdownToPdf("| Functions with CRAP \u2265 30 | 11 |\n| --- | --- |\n| covered | 0 |\n\nA well\u2011covered function.\n");
    expect(result.pdf).toContain("(\\263)");
    expect(result.pdf).toContain("well-covered");
    expect(result.pdf).not.toContain("?");
    expect(result.warnings.some((warning) => warning.includes("cannot be shown"))).toBe(false);
  });

  it("draws a symbol in prose and replaces that symbol inside a fence", () => {
    const result = markdownToPdf("\u2265\n\n```\n\u2265\n```\n");
    expect(result.pdf).toContain("(\\263)");
    expect(result.pdf).toContain("(?)");
    expect(result.warnings.some((warning) => warning.includes("cannot be shown"))).toBe(false);
  });

  it("keeps a soft break, a forced break, and a horizontal rule", () => {
    const result = markdownToPdf("one\ntwo\n\nthree  \nfour\n\n---\n\nAfter.\n");
    const texts = shown(result.pdf).map((piece) => piece.text);
    expect(texts).toContain("one two");
    expect(texts).toContain("three");
    expect(texts).toContain("four");
    expect(texts).toContain("After.");
    expect(result.pdf).toMatch(/0\.6 G 0\.5 w 72 [\d.]+ m 540 [\d.]+ l S/);
  });

  it("is plain ASCII so the text writer can save it", () => {
    const result = markdownToPdf("Caf\u00e9 \u2014 \u201cquoted\u201d \u4e2d\n");
    expect(/^[\x00-\x7f]*$/.test(result.pdf)).toBe(true);
    expect(result.pdf).toContain("\\351");
    expect(result.warnings.some((warning) => warning.includes("cannot be shown"))).toBe(true);
  });

  it("starts each folder on a new page and leaves a section where it falls", () => {
    const nested = node("group", { id: "nested", title: "Nested" }, "Inside the folder.\n");
    const kept = node("section", { id: "kept", title: "Kept" }, "Stays with the folder.\n");
    const folder = node("group", { id: "folder", title: "Folder" }, "Opener.\n", [kept, nested]);
    const another = node("group", { id: "another", title: "Another" }, "Next folder.\n");
    const opening = exportPdf([folder]);
    expect(opening.pages).toBe(2);
    expect(opening.pdf).not.toContain("page-break");
    expect(opening.pdf).not.toContain("chapter-number");
    const followed = exportPdf([
      node("section", { id: "loose", title: "Loose" }, "Before the folders.\n"),
      folder,
      another,
    ]);
    expect(followed.pages).toBe(4);
  });

  it("prints front matter notes before the body and chapter notes at the end of that chapter", () => {
    const intro = node("section", { id: "intro", title: "Introduction", unit: "text" }, "Intro body.[^1]\n\n[^1]: Intro note.\n");
    const preface = node(
      "group",
      { id: "preface", title: "Preface", role: "front" },
      "Preface body.[^1]\n\n[^1]: Front note.\n",
      [intro],
    );
    const later = node("section", { id: "later", title: "Later", unit: "text" }, "After the note.\n");
    const inside = node("section", { id: "inside", title: "Inside", unit: "text" }, "Inside text.[^2]\n\n[^2]: Inside note.\n");
    const first = node(
      "group",
      { id: "one", title: "First", unit: "chapter" },
      "First body.[^1]\n\n[^1]: First note.\n",
      [inside, later],
    );
    const second = node("section", { id: "two", title: "Second", unit: "chapter" }, "Second body.[^7]\n\n[^7]: Second note.\n");
    const part = node("group", { id: "part", title: "The Part", unit: "part" }, "Part opener.\n", [first, second]);
    const texts = shown(exportPdf([preface, part], "Book").pdf).map((piece) => piece.text);
    const at = (label: string) => {
      const index = texts.findIndex((piece) => piece.includes(label));
      expect(index, label).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(at("Front note.")).toBeGreaterThan(at("Intro body."));
    expect(at("Intro note.")).toBeGreaterThan(at("Front note."));
    expect(at("Part opener.")).toBeGreaterThan(at("Intro note."));
    expect(at("First body.")).toBeGreaterThan(at("Part opener."));
    expect(at("First note.")).toBeGreaterThan(at("After the note."));
    expect(at("Inside note.")).toBeGreaterThan(at("First note."));
    expect(at("Second body.")).toBeGreaterThan(at("Inside note."));
    expect(at("Second note.")).toBeGreaterThan(at("Second body."));
    expect(texts.filter((piece) => piece === "Notes")).toHaveLength(3);
    expect(texts.find((piece) => piece.includes("Preface body."))).toContain("[1]");
    expect(texts.find((piece) => piece.includes("Intro body."))).toContain("[2]");
    expect(texts.find((piece) => piece.includes("First body."))).toContain("[1]");
    expect(texts.find((piece) => piece.includes("Inside text."))).toContain("[2]");
    expect(texts.find((piece) => piece.includes("Second body."))).toContain("[1]");
  });

  it("prints one chapter and leaves the rest of the book out", async () => {
    const inside = node("section", { id: "inside", title: "Inside", unit: "text" }, "Inside text.[^1]\n\n[^1]: Inside note.\n");
    const first = node("group", { id: "one", title: "First", unit: "chapter" }, "First body.\n", [inside]);
    const second = node("section", { id: "two", title: "Second", unit: "chapter" }, "Second body.\n");
    await withBook({}, async (root) => {
      const chapter = exportChapter([first, second], "two");
      const result = await chapterPdf(chapter!, nodeFs(), root);
      const text = shown(result.pdf).map((piece) => piece.text).join("\n");
      expect(text).toContain("Chapter 2");
      expect(text).toContain("Second body.");
      expect(text).not.toContain("First body");
      expect(text).not.toContain("Inside");
      expect(result.pdf).toContain("(Second)");
      expect(result.pages).toBe(1);

      const earlier = await chapterPdf(exportChapter([first, second], "one")!, nodeFs(), root);
      const earlierText = shown(earlier.pdf).map((piece) => piece.text).join("\n");
      expect(earlierText).toContain("Chapter 1");
      expect(earlierText).toContain("Inside note.");
      expect(earlierText).not.toContain("Second body");
    });
  });

  it("prints a footnote that sits in a heading", () => {
    const chapter = node(
      "section",
      { id: "plane", title: "Plane", unit: "chapter" },
      "## SOLID[^2] Design Principles\n\n[^2]: Martin, 2003.\n",
    );
    const { pdf } = exportPdf([chapter], "Book");
    const text = shown(pdf).map((piece) => piece.text).join("");
    expect(text).toContain("SOLID[1] Design Principles");
    expect(text).toContain("Martin, 2003.");
    expect(text).not.toContain("[^");
  });

  it("keeps a chapter with its title when the previous page is nearly full", () => {
    const filler = "Hello.\n\n".repeat(24);
    const chapter = markdownToPdf(
      `${filler}<p class="chapter-number">Chapter 1</p>\n\n# The Title\n\nThe chapter body.\n`,
    );
    const chapterPage = pageOf(chapter.pdf, "Chapter 1");
    expect(chapterPage).toBe(pageOf(chapter.pdf, "The Title"));
    expect(chapterPage).toBe(pageOf(chapter.pdf, "The chapter body."));
    expect(firstText(chapter.pdf, chapterPage)).toBe("Chapter 1");

    const heading = markdownToPdf(`${filler}## The Future\n\n### Where next\n\nIt continues.\n`);
    const headingPage = pageOf(heading.pdf, "The Future");
    expect(headingPage).toBe(pageOf(heading.pdf, "Where next"));
    expect(headingPage).toBe(pageOf(heading.pdf, "It continues."));
    expect(firstText(heading.pdf, headingPage)).toBe("The Future");

    const part = markdownToPdf(
      `${filler}<p class="chapter-number">Part 1</p>\n\n# The Part\n\nThe part body.\n`,
    );
    const partPage = pageOf(part.pdf, "Part 1");
    expect(partPage).toBe(pageOf(part.pdf, "The Part"));
    expect(partPage).toBe(pageOf(part.pdf, "The part body."));
    expect(firstText(part.pdf, partPage)).toBe("Part 1");
  });

  it("starts a new page where the page break is set", () => {
    const scene = node("section", { id: "scene", title: "Scene", break: true }, "On its own page.\n");
    const folder = node("group", { id: "folder", title: "Folder", break: false }, "Same page.\n", [scene]);
    const followed = exportPdf([node("section", { id: "loose", title: "Loose" }, "Before.\n"), folder]);
    expect(followed.pages).toBe(2);
    const opening = exportPdf([node("section", { id: "scene", title: "Scene", break: true }, "Opens the book.\n")]);
    expect(opening.pages).toBe(1);
  });

  it("contains the book text and the notes but not the trash", () => {
    const { pdf } = exportPdf(book);
    for (const text of ["Preface", "Chapter 1", "Chapter One", "Inward", "The preface body.", "const a = \\(1\\);", "A note.", "first"]) {
      expect(pdf).toContain(text);
    }
    expect(pdf).not.toContain("Never exported");
  });

  it("escapes parentheses and backslashes in page text", () => {
    const { pdf } = markdownToPdf("a (b) c\\\\d\n");
    expect(pdf).toContain("(a \\(b\\) c");
  });

  it("flows a long book onto many pages and numbers them", () => {
    const paragraph = "word ".repeat(200) + "\n\n";
    const big = markdownToPdf(paragraph.repeat(40), "Long");
    expect(big.pages).toBeGreaterThan(5);
    expect(big.pdf).toContain(`/Count ${big.pages}`);
    expect(big.pdf).toContain(`(${big.pages}) Tj`);
  });

  it("breaks a word longer than the line", () => {
    const result = markdownToPdf("x".repeat(400) + "\n");
    expect(result.pages).toBe(1);
    expect((result.pdf.match(/\(x+\) Tj/g) ?? []).length).toBeGreaterThan(1);
  });

  it("carries export warnings through", () => {
    const deep = node("section", { id: "deep", title: "Deep" }, "###### Too deep\n");
    const result = exportPdf([deep]);
    expect(result.warnings.some((warning) => warning.includes("level 7"))).toBe(true);
  });

  it("saves through the same file writer as the Markdown export", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bookwriter-pdf-"));
    try {
      const destination = join(dir, "out", "book.pdf");
      await nodeFs().writeText(destination, exportPdf(book, "My Book").pdf);
      const bytes = readFileSync(destination);
      expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      expect(statSync(destination).size).toBeGreaterThan(500);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function shadedBox(pdf: string): { x: number; y: number; w: number; h: number } | null {
  const box = /0\.95 g ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re f/.exec(pdf);
  if (!box) return null;
  return { x: Number(box[1]), y: Number(box[2]), w: Number(box[3]), h: Number(box[4]) };
}

function codeByPage(pdf: string, lines: string[]): string[][] {
  return [...pdf.matchAll(/stream\n([\s\S]*?)endstream/g)].map((match) =>
    lines.filter((line) => match[1].includes(`(${line}) Tj`)),
  );
}

function fencedPdf(paragraphs: string[], lines: string[]): string {
  const prose = paragraphs.length ? paragraphs.join("\n\n") + "\n\n" : "";
  return markdownToPdf(prose + "```\n" + lines.join("\n") + "\n```\n").pdf;
}

/** x and y of the first text object that shows `literal` exactly. */
function placed(pdf: string, literal: string): { x: string; y: string } | null {
  const body = literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const exact = new RegExp(`\\(${body}\\) Tj`);
  for (const block of pdf.matchAll(/BT [\d.]+ g ([\d.]+) ([\d.]+) Td([\s\S]*?) ET/g)) {
    if (exact.test(block[3])) return { x: block[1], y: block[2] };
  }
  return null;
}

function unescapePdf(text: string): string {
  return text.replace(/\\([0-7]{3}|.)/g, (_, code: string) => (code.length === 3 ? String.fromCharCode(parseInt(code, 8)) : code));
}

/** Page number (from 1) of the first text run equal to `text`, ignoring the footer. */
function pageOf(pdf: string, text: string): number {
  const pages = [...pdf.matchAll(/stream\n([\s\S]*?)endstream/g)].map((match) => match[1]);
  for (let i = 0; i < pages.length; i++) {
    if (pageTexts(pages[i]).includes(text)) return i + 1;
  }
  return 0;
}

function firstText(pdf: string, page: number): string {
  const pages = [...pdf.matchAll(/stream\n([\s\S]*?)endstream/g)].map((match) => match[1]);
  return pageTexts(pages[page - 1] ?? "").find((text) => !/^\d+$/.test(text)) ?? "";
}

function pageTexts(stream: string): string[] {
  const out: string[] = [];
  for (const part of stream.matchAll(/([\d.]+) ([\d.]+) Td([\s\S]*?) ET/g)) {
    if (Number(part[2]) < 50) continue;
    const strings = [...part[3].matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((match) => unescapePdf(match[1]));
    const text = strings.join("");
    if (text) out.push(text);
  }
  return out;
}

/** The text-showing operators of the first page, as [font, size, string] in order. */
function shown(pdf: string): { font: string; text: string }[] {
  const out: { font: string; text: string }[] = [];
  for (const block of pdf.matchAll(/BT ([^\n]*?) ET/g)) {
    for (const part of block[1].matchAll(/\/(F\d) [\d.]+ Tf \(((?:\\.|[^\\)])*)\) Tj/g)) {
      out.push({ font: part[1], text: unescapePdf(part[2]) });
    }
  }
  return out;
}

function withBook<T>(files: Record<string, Buffer | string>, run: (root: string) => Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), "bookwriter-pdfpic-"));
  for (const [name, data] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), data);
  }
  return run(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

const rgbPng = makePng({ width: 2, height: 2, colorType: 2, rows: [[255, 0, 0, 0, 255, 0], [0, 0, 255, 9, 9, 9]] });
const alphaPng = makePng({ width: 2, height: 1, colorType: 6, rows: [[1, 2, 3, 255, 4, 5, 6, 100]] });

describe("pdf code", () => {
  it("sets inline code in Courier and the rest in Helvetica on the same line", () => {
    const { pdf } = markdownToPdf("Call `foo(bar)` now and **bold** and *soft*.\n");
    const line = shown(pdf).filter((piece) => piece.text.includes("Call") || piece.font === "F3" || piece.text.includes("now"));
    expect(line.map((piece) => piece.font)).toEqual(["F1", "F3", "F1"]);
    expect(line[1].text).toBe("foo(bar)");
    const fonts = shown(pdf).map((piece) => piece.font);
    expect(fonts).toContain("F2");
    expect(fonts).toContain("F4");
    // All on one text object, so it is one line on the page.
    expect(pdf).toMatch(/\(Call \) Tj \/F3 [\d.]+ Tf \(foo\\\(bar\\\)\) Tj/);
  });

  it("does not break a short code span across lines", () => {
    const text = "word ".repeat(13) + "`abc def` tail\n";
    const { pdf } = markdownToPdf(text);
    const code = shown(pdf).filter((piece) => piece.font === "F3");
    expect(code.map((piece) => piece.text)).toEqual(["abc def"]);
  });

  it("keeps code spans in Courier inside headings, lists, quotes and tables", () => {
    const { pdf } = markdownToPdf("# Title `x`\n\n- item `y`\n\n> quote `z`\n\n| a | b |\n| - | - |\n| `c` | d |\n");
    const code = shown(pdf).filter((piece) => piece.font === "F3").map((piece) => piece.text);
    expect(code).toEqual(["x", "y", "z", "c"]);
  });

  it("lays out a fenced block line by line with indentation, in Courier, on a shaded box", () => {
    const { pdf } = markdownToPdf("```clojure\n(defn f [x]\n  (inc x))\n\n\t(tabbed)\n```\n");
    const code = shown(pdf).filter((piece) => piece.font === "F3").map((piece) => piece.text);
    expect(code).toEqual(["(defn f [x]", "  (inc x))", "    (tabbed)"]);
    expect(pdf).toMatch(/0\.95 g [\d.]+ [\d.]+ 468\.00 [\d.]+ re f/);
    // The three lines sit at descending baselines and the blank line takes a row of its own.
    const ys = [...pdf.matchAll(/BT 0 g ([\d.]+) ([\d.]+) Td \/F3/g)].map((m) => Number(m[2]));
    expect(ys[0] - ys[1]).toBeCloseTo(11.5);
    expect(ys[1] - ys[2]).toBeCloseTo(23);
    // Indentation is real spaces, so it is the same x for every line.
    const xs = [...pdf.matchAll(/BT 0 g ([\d.]+) ([\d.]+) Td \/F3/g)].map((m) => m[1]);
    expect(new Set(xs)).toEqual(new Set(["79.00"]));
  });

  it("expands tabs to the next four-column stop", () => {
    expect(expandTabs("\tx")).toBe("    x");
    expect(expandTabs("ab\tx")).toBe("ab  x");
    expect(expandTabs("abcd\tx")).toBe("abcd    x");
  });

  it("escapes parentheses and backslashes in code", () => {
    const { pdf } = markdownToPdf("```\nprintf(\"%s\\n\", (a));\n```\n\nInline `a\\b (c)` here.\n");
    expect(pdf).toContain("(printf\\(\"%s\\\\n\", \\(a\\)\\);) Tj");
    expect(pdf).toContain("(a\\\\b \\(c\\)) Tj");
  });

  it("cuts an over-long code line at the box edge and marks the continuation", () => {
    const { pdf } = markdownToPdf("```\n" + "0123456789".repeat(20) + "\n```\n");
    const rows = shown(pdf).filter((piece) => piece.font === "F3" && piece.text !== "\u00bb" && piece.text !== "\xbb");
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.map((row) => row.text).join("")).toBe("0123456789".repeat(20));
    expect(rows[0].text).toHaveLength(83);
    for (const row of rows) expect(row.text.length * 0.6 * 9).toBeLessThanOrEqual(468);
    expect(pdf).toContain("0.45 g");
  });

  it("splits a tall code block between pages without losing a line", () => {
    const lines = Array.from({ length: 150 }, (_, i) => `line ${i}`);
    const result = markdownToPdf("Intro.\n\n```\n" + lines.join("\n") + "\n```\n\nAfter.\n");
    expect(result.pages).toBeGreaterThan(2);
    const code = shown(result.pdf).filter((piece) => piece.font === "F3").map((piece) => piece.text);
    expect(code).toEqual(lines);
  });

  it("indents an indented code block and a fence inside a list", () => {
    const plain = shadedBox(markdownToPdf("```\ncode\n```\n").pdf);
    const box = shadedBox(markdownToPdf("- item\n\n  ```\n  code\n  ```\n").pdf);
    expect(plain).not.toBeNull();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThan(plain!.x);
    expect(box!.w).toBeLessThan(plain!.w);
    expect(box!.x - plain!.x).toBe(plain!.w - box!.w);
  });

  it("places a one-line block at the top of an empty page and continues below the box", () => {
    const { pdf } = markdownToPdf("```\nZ\n```\n\nAfter.\n");
    const code = placed(pdf, "Z");
    const after = placed(pdf, "After.");
    const box = shadedBox(pdf);
    expect(code).not.toBeNull();
    expect(after).not.toBeNull();
    expect(box).not.toBeNull();
    expect(Number(code!.y)).toBeGreaterThan(box!.y);
    expect(Number(code!.y)).toBeLessThan(box!.y + box!.h);
    expect(Number(code!.x)).toBeGreaterThan(box!.x);
    expect(Number(code!.x)).toBeLessThan(box!.x + box!.w);
    expect(Number(after!.y)).toBeLessThan(box!.y);
    expect(Number(after!.x)).toBe(box!.x);
    const baselines = [...pdf.matchAll(/[\d.]+ ([\d.]+) Td/g)].map((match) => Number(match[1]));
    expect(Math.max(...baselines.filter((y) => y > 50))).toBe(Number(code!.y));
  });

  it("drops two points before a block that follows a paragraph", () => {
    const bare = Number(placed(markdownToPdf("```\nZ\n```\n").pdf, "Z")!.y);
    const followed = Number(placed(markdownToPdf("Intro.\n\n```\nZ\n```\n").pdf, "Z")!.y);
    const prose = markdownToPdf("Intro.\n\nNext.\n").pdf;
    const stride = Number(placed(prose, "Intro.")!.y) - Number(placed(prose, "Next.")!.y);
    expect(bare - followed).toBe(stride + 2);
  });

  it("does not mark a code line that fills the box exactly", () => {
    const line = "a".repeat(83);
    const { pdf } = markdownToPdf("```\n" + line + "\n```\n");
    expect(shown(pdf).filter((piece) => piece.font === "F3").map((piece) => piece.text)).toEqual([line]);
    expect(pdf).not.toContain("0.45 g");
  });

  it("fills the first page with code before carrying the rest", () => {
    const lines = (count: number) => Array.from({ length: count }, (_, i) => `L${String(i).padStart(2, "0")}`);
    const pages = codeByPage(fencedPdf(["Intro."], lines(80)), lines(80));
    const more = codeByPage(fencedPdf(["Intro."], lines(100)), lines(100));
    expect(pages.flat()).toEqual(lines(80));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0].length).toBe(more[0].length);
    expect(pages[0].length).toBeGreaterThan(pages[1].length);
  });

  it("moves a code block that will not fit onto the next page", () => {
    const code = ["C0", "C1", "C2"];
    const layouts = Array.from({ length: 36 }, (_, n) => codeByPage(fencedPdf(Array.from({ length: n }, (_, i) => `P${i}`), code), code));
    const kept = layouts.filter((pages) => pages[0]?.length === 3);
    const moved = layouts.filter((pages) => pages[0]?.length === 0 && pages[1]?.length === 3);
    const orphan = layouts.filter((pages) => pages[0]?.length === 1);
    expect(kept.length).toBeGreaterThan(0);
    expect(moved.length).toBeGreaterThan(0);
    expect(orphan).toEqual([]);
  });

  it("keeps two code lines when that is all the page can hold", () => {
    const code = ["A", "B", "C"];
    let count = 0;
    while (count < 40 && codeByPage(fencedPdf([...Array.from({ length: count }, (_, i) => `P${i}`), "End"], code), code)[0]?.length === 3) count++;
    const fitCount = count - 1;
    expect(fitCount).toBeGreaterThan(0);
    let tail = 0;
    const at = (width: number) =>
      codeByPage(fencedPdf([...Array.from({ length: fitCount }, (_, i) => `P${i}`), "End " + "w".repeat(width)], code), code);
    while (tail < 120 && at(tail)[0]?.length === 3) tail++;
    expect(at(tail)[0]).toEqual(["A", "B"]);
    expect(at(tail)[1]).toEqual(["C"]);
  });
});

describe("pdf pictures", () => {
  it("shows a picture in a heading as its alt text", () => {
    const { pdf } = markdownToPdf("## See ![Dot](images/a.png)\n\n## Empty ![](images/b.png)\n");
    const runs = shown(pdf).map((piece) => `${piece.font} ${piece.text}`);
    expect(runs).toContain("F4 [Dot]");
    expect(runs).toContain("F4 [image]");
  });

  it("finds the pictures a text refers to", () => {
    expect(pictureSources("![a](images/a.png)\n\ntext ![b](b.jpg){width=10%} and ![a](images/a.png)\n")).toEqual(["images/a.png", "b.jpg"]);
  });

  it("embeds the picture now on disk when the same file name is replaced", async () => {
    await withBook({ "images/rafael-heredia-2028.jpg": makeJpeg(40, 20) }, async (root) => {
      const md = "![Rafael](images/rafael-heredia-2028.jpg)\n";
      const first = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md)).pdf;
      expect(first).toContain("/Width 40 /Height 20");

      writeFileSync(join(root, "images/rafael-heredia-2028.jpg"), makeJpeg(80, 30));
      const second = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md)).pdf;
      expect(second).toContain("/Width 80 /Height 30");
      expect(second).not.toContain("/Width 40 /Height 20");
    });
  });

  it("embeds a JPEG untouched and a PNG as Flate, scaled to fit the page width", async () => {
    await withBook({ "images/photo.jpg": makeJpeg(1200, 600), "images/dot.png": rgbPng }, async (root) => {
      const md = "![Big photo](images/photo.jpg)\n\n![Dot](images/dot.png)\n";
      const pictures = await loadPictures(nodeFs(), root, md);
      const { pdf, warnings } = markdownToPdf(md, "T", pictures);
      expect(warnings).toEqual([]);
      expect(pdf).toContain("/Subtype /Image /Width 1200 /Height 600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCII85Decode /DCTDecode]");
      expect(pdf).toContain("/Filter [/ASCII85Decode /FlateDecode] /DecodeParms [null << /Predictor 15 /Colors 3");
      expect(/^[\x00-\x7f]*$/.test(pdf)).toBe(true);
      // The wide photo is scaled to the 468 pt text width and keeps its 2:1 shape.
      expect(pdf).toMatch(/q 468 0 0 234 72 [\d.]+ cm \/Im0 Do Q/);
      // The 2x2 dot is shown at its natural 96 dpi size (1.5 pt per pixel), centred.
      expect(pdf).toMatch(/q 1\.5 0 0 1\.5 [\d.]+ [\d.]+ cm \/Im1 Do Q/);
      expect(pdf).toContain("/XObject << /Im0");
      // Caption text is the alt text, in italics, and the [alt] placeholder is not used.
      expect(shown(pdf)).toContainEqual({ font: "F4", text: "Big photo" });
      expect(pdf).not.toContain("[Big photo]");
    });
  });

  it("gives a picture with transparency a soft mask", async () => {
    await withBook({ "a.png": alphaPng }, async (root) => {
      const md = "![Glass](a.png)\n";
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const mask = /\/SMask (\d+) 0 R/.exec(pdf);
      expect(mask).not.toBeNull();
      expect(pdf).toContain(`${mask![1]} 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceGray`);
    });
  });

  it("honours a {width=} block and does not print it", async () => {
    await withBook({ "a.png": rgbPng }, async (root) => {
      const md = "![Half](a.png){width=50%}\n";
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      expect(pdf).toMatch(/q 234 0 0 234 /);
      expect(pdf).not.toContain("width=");
      const inches = await (async () => {
        const text = "![In](a.png){width=2in}\n";
        return markdownToPdf(text, "", await loadPictures(nodeFs(), root, text)).pdf;
      })();
      expect(inches).toMatch(/q 144 0 0 144 /);
    });
  });

  it("shrinks a tall picture to fit the page height and keeps it whole on one page", async () => {
    await withBook({ "tall.jpg": makeJpeg(100, 2000) }, async (root) => {
      const md = "Text before.\n\n![Tall](tall.jpg)\n\nText after.\n";
      const result = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const match = /q ([\d.]+) 0 0 ([\d.]+) [\d.]+ ([\d.]+) cm \/Im0 Do Q/.exec(result.pdf)!;
      const [w, h, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
      expect(h).toBeLessThan(648);
      expect(w / h).toBeCloseTo(100 / 2000, 2);
      expect(y).toBeGreaterThanOrEqual(72);
      expect(y + h).toBeLessThanOrEqual(720 + 0.01);
    });
  });

  it("moves a picture that does not fit the rest of the page to the next one", async () => {
    await withBook({ "p.jpg": makeJpeg(600, 400) }, async (root) => {
      const filler = ("word ".repeat(120) + "\n\n").repeat(3);
      const md = filler + "![Fits not](p.jpg)\n";
      const result = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const pages = result.pdf.split("/Type /Page /Parent");
      const pageWithImage = pages.findIndex((page) => page.includes("/Im0 Do"));
      expect(pageWithImage).toBeGreaterThan(0);
      expect(result.pages).toBe(2);
      expect(pages[pageWithImage]).toContain("/XObject");
    });
  });

  it("uses one picture object for a picture shown twice", async () => {
    await withBook({ "a.png": rgbPng }, async (root) => {
      const md = "![One](a.png)\n\n![Two](a.png)\n";
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      expect((pdf.match(/\/Subtype \/Image/g) ?? []).length).toBe(1);
      expect((pdf.match(/\/Im0 Do/g) ?? []).length).toBe(2);
    });
  });

  it("warns and shows [alt] for a missing, unsupported or outside picture, without failing", async () => {
    await withBook({ "bad.png": Buffer.from("not a picture at all"), "old.gif": Buffer.from("GIF89a......") }, async (root) => {
      const md = "![Gone](missing.png)\n\n![Bad](bad.png)\n\n![Old](old.gif)\n\n![Out](../secret.png)\n\n![Web](https://example.com/a.png)\n";
      const { pdf, warnings, pages } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      expect(pages).toBe(1);
      expect(warnings).toHaveLength(5);
      expect(warnings[0]).toContain('"missing.png" is not in the PDF: the file could not be read');
      expect(warnings[1]).toContain("only JPEG and PNG");
      expect(warnings[3]).toContain("outside the book folder");
      for (const alt of ["Gone", "Bad", "Old", "Out", "Web"]) expect(shown(pdf)).toContainEqual({ font: "F4", text: `[${alt}]` });
      expect(pdf).not.toContain("/Subtype /Image");
    });
  });

  it("keeps the [alt] text when no pictures were loaded", () => {
    const result = markdownToPdf("![Alt words](a.png)\n");
    expect(shown(result.pdf)).toContainEqual({ font: "F4", text: "[Alt words]" });
    expect(result.warnings).toHaveLength(1);
  });

  it("puts a picture inside a sentence on its own line without losing the text", async () => {
    await withBook({ "a.png": rgbPng }, async (root) => {
      const md = "Before ![Dot](a.png) after.\n";
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const words = shown(pdf).map((piece) => piece.text).join("|");
      expect(words).toContain("Before");
      expect(words).toContain("after.");
      expect(pdf).toContain("/Im0 Do");
      expect(words).not.toContain("Dot");
    });
  });

  it("applies EXIF orientation to a rotated photo", async () => {
    await withBook({ "r.jpg": makeJpeg(300, 200, 3, 6) }, async (root) => {
      const md = "![Turned](r.jpg)\n";
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      // Orientation 6 shows the 300x200 data as a 200x300 portrait picture (225 x 150 pt natural, so 150 wide, 225 tall).
      expect(pdf).toMatch(/q 0 -225 150 0 [\d.]+ [\d.]+ cm \/Im0 Do Q/);
    });
  });

  it("builds a whole book with pictures and writes a readable file", async () => {
    await withBook({ "images/a.png": rgbPng, "images/b.jpg": makeJpeg(50, 50) }, async (root) => {
      const nodes = [
        node("section", { id: "s", title: "Pics" }, "Look: ![Dot](images/a.png)\n\n![Nope](images/none.png)\n\n![Cam](<images/b.jpg>)\n\n```\ncode (x)\n```\n"),
      ];
      const result = await exportPdfWithPictures(nodes, "Pic Book", nodeFs(), root);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain("images/none.png");
      const destination = join(root, "out", "book.pdf");
      await nodeFs().writeText(destination, result.pdf);
      const bytes = readFileSync(destination);
      expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      // The file is byte-for-byte what was built, so the offsets in the xref are still right.
      expect(bytes.toString("latin1")).toBe(result.pdf);
      const startxref = Number(/startxref\n(\d+)\n/.exec(result.pdf)![1]);
      expect(bytes.subarray(startxref, startxref + 4).toString("latin1")).toBe("xref");
      const entries = [...result.pdf.matchAll(/^(\d{10}) 00000 n $/gm)];
      entries.forEach((entry, index) => {
        const at = Number(entry[1]);
        expect(result.pdf.slice(at, at + `${index + 1} 0 obj`.length)).toBe(`${index + 1} 0 obj`);
      });
      // Declared stream lengths are exact.
      const streams = [...result.pdf.matchAll(/\/Length (\d+)[^>]*>>\nstream\n([\s\S]*?)endstream/g)];
      expect(streams.length).toBeGreaterThan(2);
      for (const stream of streams) {
        // A picture's data is followed by a line end that is not part of the length; page content ends in its own.
        expect([stream[2].length, stream[2].length - 1]).toContain(Number(stream[1]));
        expect(stream[2].endsWith("\n")).toBe(true);
      }
    });
  });

  it("keeps a zero width out and honours a one-point width", async () => {
    await withBook({ "a.png": rgbPng }, async (root) => {
      const zero = "![Dot](a.png){width=0}\n";
      const one = "![Dot](a.png){width=1pt}\n";
      const fs = nodeFs();
      expect(markdownToPdf(zero, "", await loadPictures(fs, root, zero)).pdf).toMatch(/q 1\.5 0 0 1\.5 /);
      expect(markdownToPdf(one, "", await loadPictures(fs, root, one)).pdf).toMatch(/q 1 0 0 1 /);
    });
  });

  it("centres a caption under a picture that sits in a list", async () => {
    await withBook({ "a.png": rgbPng }, async (root) => {
      const md = "- ![Cap](a.png)\n";
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      expect(placed(pdf, "Cap")).toEqual({ x: "308.29", y: expect.any(String) });
    });
  });
});

function imageBox(pdf: string, index = 0): { w: number; h: number; x: number; y: number } {
  const matches = [...pdf.matchAll(/q ([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) cm \/Im\d+ Do Q/g)];
  expect(matches[index]).toBeTruthy();
  const match = matches[index];
  return { w: Number(match[1]), h: Number(match[2]), x: Number(match[3]), y: Number(match[4]) };
}

function textLines(pdf: string): { x: number; y: number; text: string }[] {
  const out: { x: number; y: number; text: string }[] = [];
  for (const block of pdf.matchAll(/BT [\d.]+ g ([\d.]+) ([\d.]+) Td([\s\S]*?) ET/g)) {
    const text = [...block[3].matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((part) => unescapePdf(part[1])).join("");
    if (text) out.push({ x: Number(block[1]), y: Number(block[2]), text });
  }
  return out;
}

function lineContaining(pdf: string, snippet: string): { x: number; y: number; text: string } | null {
  return textLines(pdf).find((line) => line.text.includes(snippet)) ?? null;
}

function beside(text: { y: number } | null, image: { y: number; h: number }): boolean {
  if (!text) return false;
  return text.y < image.y + image.h && text.y > image.y;
}

const wrapWords =
  "The river ran under the old stones and the carts went over them every market day while the mill wheel turned and the children counted the arches from the bank. ";

describe("pdf floated pictures", () => {
  it("sits a right float on the right edge and wraps the following text beside it", async () => {
    await withBook({ "bridge.jpg": makeJpeg(400, 300) }, async (root) => {
      const md = `![The bridge](bridge.jpg){width=35% float=right}\n\n${wrapWords.repeat(4)}\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const image = imageBox(pdf);
      expect(image.x + image.w).toBeCloseTo(540, 0);
      expect(image.w).toBeCloseTo(468 * 0.35, 0);
      const first = lineContaining(pdf, "The river");
      expect(first?.x).toBe(72);
      expect(beside(first, image)).toBe(true);
      expect(first!.x + 20).toBeLessThan(image.x);
      expect(pdf).not.toContain("float=right");
      expect(shown(pdf)).toContainEqual({ font: "F4", text: "The bridge" });
      const caption = placed(pdf, "The bridge");
      expect(caption).not.toBeNull();
      expect(Number(caption!.x)).toBeGreaterThan(300);
      expect(Number(caption!.y)).toBeLessThan(image.y);
    });
  });

  it("sits a left float on the left edge and starts the wrapped text to its right", async () => {
    await withBook({ "bridge.jpg": makeJpeg(400, 300) }, async (root) => {
      const md = `![The bridge](bridge.jpg){width=35% float=left} ${wrapWords.repeat(4)}\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const image = imageBox(pdf);
      expect(image.x).toBeCloseTo(72, 0);
      const first = lineContaining(pdf, "The river");
      expect(first!.x).toBeGreaterThan(image.x + image.w + 8);
      expect(beside(first, image)).toBe(true);
    });
  });

  it("returns text to the full column once it has passed the picture and its caption", async () => {
    await withBook({ "bridge.jpg": makeJpeg(200, 80) }, async (root) => {
      const md = `![Span](bridge.jpg){width=30% float=left}\n\n${wrapWords.repeat(8)}\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const image = imageBox(pdf);
      const caption = placed(pdf, "Span");
      expect(caption).not.toBeNull();
      expect(Number(caption!.y)).toBeLessThan(image.y);
      expect(Number(caption!.x)).toBeLessThan(200);
      const lines = [...pdf.matchAll(/BT 0 g ([\d.]+) ([\d.]+) Td([\s\S]*?) ET/g)]
        .map((match) => ({ x: Number(match[1]), y: Number(match[2]), text: match[3] }))
        .filter((line) => line.text.includes("river") || line.text.includes("stones"));
      const besideLines = lines.filter((line) => line.y > image.y && line.y < image.y + image.h);
      const below = lines.filter((line) => line.y < Number(caption!.y) - 2);
      expect(besideLines.length).toBeGreaterThan(0);
      expect(besideLines.every((line) => line.x > image.x + image.w)).toBe(true);
      expect(below.length).toBeGreaterThan(0);
      expect(below.some((line) => line.x === 72)).toBe(true);
    });
  });

  it("keeps a picture without float centred, and ignores a float that is not left or right", async () => {
    await withBook({ "a.png": rgbPng }, async (root) => {
      const plain = "![Half](a.png){width=50%}\n";
      const plainPdf = markdownToPdf(plain, "", await loadPictures(nodeFs(), root, plain)).pdf;
      expect(plainPdf).toMatch(/q 234 0 0 234 /);
      const plainBox = imageBox(plainPdf);
      expect(plainBox.x).toBeCloseTo(72 + (468 - 234) / 2, 0);

      const invalid = "![Half](a.png){width=50% float=sideways}\n";
      const invalidPdf = markdownToPdf(invalid, "", await loadPictures(nodeFs(), root, invalid)).pdf;
      const invalidBox = imageBox(invalidPdf);
      expect(invalidBox.w).toBeCloseTo(234, 0);
      expect(invalidBox.x).toBeCloseTo(plainBox.x, 0);
      expect(invalidPdf).not.toContain("float=sideways");
    });
  });

  it("moves a float that does not fit the rest of the page onto the next page", async () => {
    await withBook({ "p.jpg": makeJpeg(600, 400) }, async (root) => {
      const filler = ("word ".repeat(120) + "\n\n").repeat(3);
      const md = `${filler}![Fits not](p.jpg){width=40% float=right}\n\nAfter the picture the text continues on the new page beside the float.\n`;
      const result = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const pages = result.pdf.split("/Type /Page /Parent");
      const pageWithImage = pages.findIndex((page) => page.includes("/Im0 Do"));
      expect(pageWithImage).toBeGreaterThan(0);
      expect(pages[pageWithImage]).toContain("After");
    });
  });

  it("places two floats on opposite sides and keeps the text between them", async () => {
    await withBook({ "left.jpg": makeJpeg(300, 200), "right.jpg": makeJpeg(300, 200) }, async (root) => {
      const md =
        `![Left](left.jpg){width=28% float=left}\n\n![Right](right.jpg){width=28% float=right}\n\n${wrapWords.repeat(5)}\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const left = imageBox(pdf, 0);
      const right = imageBox(pdf, 1);
      expect(left.x).toBeCloseTo(72, 0);
      expect(right.x + right.w).toBeCloseTo(540, 0);
      const first = lineContaining(pdf, "The river");
      expect(first!.x).toBeGreaterThan(left.x + left.w);
      expect(first!.x).toBeLessThan(right.x);
    });
  });

  it("does not squeeze text beside a float that leaves too little room", async () => {
    await withBook({ "wide.jpg": makeJpeg(800, 200) }, async (root) => {
      const md = `![Wide](wide.jpg){width=100% float=right}\n\nThe text after a full-width float stays on its own lines.\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const image = imageBox(pdf);
      const after = lineContaining(pdf, "The text after");
      expect(after?.x).toBe(72);
      expect(after!.y).toBeLessThan(image.y);
    });
  });

  it("stacks two floats on the same side and keeps the text beside both", async () => {
    await withBook({ "a.jpg": makeJpeg(200, 120), "b.jpg": makeJpeg(200, 120) }, async (root) => {
      const md = `![One](a.jpg){width=30% float=left}\n\n![Two](b.jpg){width=30% float=left}\n\n${wrapWords.repeat(6)}\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const first = imageBox(pdf, 0);
      const second = imageBox(pdf, 1);
      expect(first.x).toBeCloseTo(72, 0);
      expect(second.x).toBeCloseTo(72, 0);
      expect(second.y + second.h).toBeLessThan(first.y);
      const besideSecond = lineContaining(pdf, "The river");
      expect(besideSecond!.x).toBeGreaterThan(first.x + first.w);
    });
  });

  it("splits a long word that cannot fit beside a float", async () => {
    await withBook({ "bridge.jpg": makeJpeg(400, 200) }, async (root) => {
      const long = "Supercalifragilisticexpialidocious".repeat(4);
      const md = `![Bridge](bridge.jpg){width=40% float=left}\n\n${long} after.\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const image = imageBox(pdf);
      const pieces = textLines(pdf).filter((line) => line.text.includes("Super") || line.text.includes("docious"));
      expect(pieces.length).toBeGreaterThan(1);
      expect(pieces.every((line) => line.x > image.x + image.w || line.y < image.y)).toBe(true);
    });
  });

  it("keeps a hard line break in the text beside a float", async () => {
    await withBook({ "bridge.jpg": makeJpeg(300, 180) }, async (root) => {
      const md = `![Bridge](bridge.jpg){width=35% float=right}\n\nFirst line beside the picture.  \nSecond line beside the picture.\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      expect(lineContaining(pdf, "First line")).not.toBeNull();
      expect(lineContaining(pdf, "Second line")).not.toBeNull();
      expect(lineContaining(pdf, "First line")!.y).toBeGreaterThan(lineContaining(pdf, "Second line")!.y);
      const blank = `![Bridge](bridge.jpg){width=35% float=right}\n\nHello  \n\u00a0\nWorld beside the picture.\n`;
      const blankPdf = markdownToPdf(blank, "", await loadPictures(nodeFs(), root, blank)).pdf;
      expect(lineContaining(blankPdf, "Hello")).not.toBeNull();
      expect(lineContaining(blankPdf, "World")).not.toBeNull();
    });
  });

  it("places the second of two wide opposite floats as an ordinary picture", async () => {
    await withBook({ "left.jpg": makeJpeg(300, 160), "right.jpg": makeJpeg(300, 160) }, async (root) => {
      const md = `![Left](left.jpg){width=55% float=left}\n\n![Right](right.jpg){width=55% float=right}\n\nAfter both pictures.\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const left = imageBox(pdf, 0);
      const right = imageBox(pdf, 1);
      expect(left.x).toBeCloseTo(72, 0);
      expect(right.x).toBeCloseTo(72 + (468 - right.w) / 2, 0);
      expect(lineContaining(pdf, "After both")!.y).toBeLessThan(right.y);
    });
  });

  it("continues wrapping text on the next page after a float stays behind", async () => {
    await withBook({ "bridge.jpg": makeJpeg(200, 80) }, async (root) => {
      const md = `![Bridge](bridge.jpg){width=30% float=left}\n\n${wrapWords.repeat(40)}\n`;
      const result = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      expect(result.pages).toBeGreaterThan(1);
      const pages = result.pdf.split("/Type /Page /Parent");
      expect(pages[1]).toContain("/Im0 Do");
      expect(pages[2]).toContain("river");
      expect(pages[2]).not.toContain("/Im0 Do");
    });
  });

  it("keeps every wrapped word, including the line after a split long word", async () => {
    await withBook({ "bridge.jpg": makeJpeg(400, 200) }, async (root) => {
      const words = "The river ran under the old stones and the carts went over them every market day while the mill wheel turned. ";
      const md = `![Bridge](bridge.jpg){width=40% float=left}\n\n${words.repeat(3)}\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const lines = textLines(pdf).filter((line) => /river|over|turned|market|wheel/.test(line.text));
      expect(lines[0].text).toBe("The river ran under the old stones and the carts went");
      expect(lines[1].text).toBe("over them every market day while the mill wheel");

      const tight = `${Array.from({ length: 19 }, () => "nn").join(" ")} . next`;
      const tightMd = `![Bridge](bridge.jpg){width=35% float=left}\n\n${tight}\n`;
      const tightPdf = markdownToPdf(tightMd, "", await loadPictures(nodeFs(), root, tightMd)).pdf;
      expect(lineContaining(tightPdf, "nn nn")!.text.endsWith("nn .")).toBe(true);
      expect(lineContaining(tightPdf, "next")!.text).toBe("next");
      expect(lines.map((line) => line.text).join(" ")).toBe(words.repeat(3).trim());

      const right = `![Bridge](bridge.jpg){width=40% float=right}\n\n${words.repeat(2)}\n`;
      const rightPdf = markdownToPdf(right, "", await loadPictures(nodeFs(), root, right)).pdf;
      expect(lineContaining(rightPdf, "The river")!.text).toBe("The river ran under the old stones and the carts went");

      const long = "Wideword".repeat(20);
      const split = `![Bridge](bridge.jpg){width=40% float=left}\n\nStart ${long} end.\n`;
      const splitPdf = markdownToPdf(split, "", await loadPictures(nodeFs(), root, split)).pdf;
      const bits = textLines(splitPdf)
        .map((line) => line.text)
        .filter((text) => text === "Start" || text.includes("Wide") || text.includes("word") || text.includes("end."));
      expect(bits.join("").replace(/ /g, "")).toBe(`Start${long}end.`);
      expect(bits[0]).toBe("Start");
      expect(bits[bits.length - 1].endsWith(" end.")).toBe(true);
    });
  });

  it("sizes a float from height alone and keeps a left float inside a list indented", async () => {
    await withBook({ "bridge.jpg": makeJpeg(200, 100) }, async (root) => {
      const sized = "![Bridge](bridge.jpg){height=2in float=left}\n\nBeside the tall measure.\n";
      const sizedPdf = markdownToPdf(sized, "", await loadPictures(nodeFs(), root, sized)).pdf;
      const sizedBox = imageBox(sizedPdf);
      expect(sizedBox.h).toBeCloseTo(144, 0);
      expect(sizedBox.w).toBeCloseTo(288, 0);
      expect(sizedBox.x).toBeCloseTo(72, 0);

      const listed = "- ![Cap](bridge.jpg){width=30% float=left}\n";
      const listedPdf = markdownToPdf(listed, "", await loadPictures(nodeFs(), root, listed)).pdf;
      expect(imageBox(listedPdf).x).toBeCloseTo(94, 0);
    });
  });

  it("centres a caption on its float and stacks the next float below that caption", async () => {
    await withBook({ "bridge.jpg": makeJpeg(200, 100) }, async (root) => {
      const md = "![One](bridge.jpg){width=30% float=left}\n\n![Two](bridge.jpg){width=30% float=left}\n\nBeside both.\n";
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const first = imageBox(pdf, 0);
      const second = imageBox(pdf, 1);
      const one = placed(pdf, "One");
      const two = placed(pdf, "Two");
      expect(one).not.toBeNull();
      expect(two).not.toBeNull();
      expect(Number(one!.x)).toBeGreaterThan(first.x + 20);
      expect(Number(one!.x)).toBeLessThan(first.x + first.w / 2);
      expect(Number(two!.x)).toBeGreaterThan(second.x + 20);
      expect(Number(two!.x)).toBeLessThan(second.x + second.w / 2);
      expect(second.y + second.h).toBeLessThan(Number(one!.y) - 8);
    });
  });

  it("keeps a tall captioned picture and its caption on the page", async () => {
    await withBook({ "tall.jpg": makeJpeg(80, 2400) }, async (root) => {
      const plain = "![Tall caption here](tall.jpg)\n\nAfter.\n";
      const plainPdf = markdownToPdf(plain, "", await loadPictures(nodeFs(), root, plain)).pdf;
      const plainBox = imageBox(plainPdf);
      const plainCaption = placed(plainPdf, "Tall caption here");
      expect(plainBox.h).toBeLessThan(630);
      expect(plainBox.y).toBeGreaterThanOrEqual(72);
      expect(Number(plainCaption!.y)).toBeGreaterThanOrEqual(72);

      const floated = "![Tall caption here](tall.jpg){width=40% float=left}\n\nBeside.\n";
      const floatedPdf = markdownToPdf(floated, "", await loadPictures(nodeFs(), root, floated)).pdf;
      const floatedBox = imageBox(floatedPdf);
      const lastCaption = lineContaining(floatedPdf, "here");
      expect(floatedBox.y).toBeGreaterThanOrEqual(72);
      expect(lastCaption!.y).toBeGreaterThanOrEqual(72);
      expect(lastCaption!.x).toBeGreaterThanOrEqual(floatedBox.x - 1);
    });
  });

  it("wraps a list item inside the indented column", () => {
    const { pdf } = markdownToPdf(
      "- a list item with enough words that the line must wrap before the right margin of the indented column because the item is long enough to need two lines of text here.\n",
    );
    const first = lineContaining(pdf, "a list item");
    const second = lineContaining(pdf, "column because");
    expect(first?.text.endsWith("indented")).toBe(true);
    expect(second?.text.startsWith("column because")).toBe(true);
    expect(first?.x).toBe(94);
  });

  it("keeps wrapped lines above the bottom margin on the page after a float", async () => {
    await withBook({ "bridge.jpg": makeJpeg(200, 80) }, async (root) => {
      const words = "The river ran under the old stones and the carts went over them every market day. ";
      const md = `![Bridge](bridge.jpg){width=30% float=left}\n\n${words.repeat(80)}\n`;
      const result = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      expect(result.pages).toBeGreaterThan(1);
      const later = textLines(result.pdf).filter((line) => line.text.includes("river") || line.text.includes("market"));
      expect(later.every((line) => line.y >= 72)).toBe(true);
    });
  });

  it("returns uncaptioned float text to full width once the picture ends", async () => {
    await withBook({ "bridge.jpg": makeJpeg(200, 80) }, async (root) => {
      const words = "The river ran under the old stones and the carts went over them every market day. ";
      const md = `![B](bridge.jpg){width=35% float=left} ${words.repeat(4)}\n`;
      const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
      const image = imageBox(pdf);
      const body = textLines(pdf).filter((line) => /river|market|stones/.test(line.text));
      expect(body.some((line) => line.x > image.x + image.w)).toBe(true);
      expect(body[body.length - 1].x).toBe(72);
      expect(body.filter((line) => line.x > image.x + image.w).length).toBeGreaterThan(2);
    });
  });

  it("clears a float before a heading, a code block, a table, a rule, a list, and a quote", async () => {
    await withBook({ "bridge.jpg": makeJpeg(400, 400) }, async (root) => {
      const blocks = [
        "# After heading",
        "```\ncode line\n```",
        "| Head |\n| --- |\n| cell |",
        "---",
        "- listed item",
        "> quoted line",
      ];
      for (const block of blocks) {
        const md = `![Tall](bridge.jpg){width=40% float=right}\n\nShort.\n\n${block}\n`;
        const { pdf } = markdownToPdf(md, "", await loadPictures(nodeFs(), root, md));
        const image = imageBox(pdf);
        const marker =
          block.startsWith("#")
            ? lineContaining(pdf, "After heading")
            : block.startsWith("```")
              ? lineContaining(pdf, "code line")
              : block.startsWith("|")
                ? lineContaining(pdf, "Head")
                : block.startsWith("---")
                  ? null
                  : block.startsWith("-")
                    ? lineContaining(pdf, "listed item")
                    : lineContaining(pdf, "quoted line");
        if (block.startsWith("---")) {
          const rule = /0\.6 G 0\.5 w 72 ([\d.]+) m 540/.exec(pdf);
          expect(rule).not.toBeNull();
          expect(Number(rule![1])).toBeLessThan(image.y);
        } else {
          expect(marker).not.toBeNull();
          expect(marker!.y).toBeLessThan(image.y);
        }
      }
    });
  });
});

describe("pdf edges", () => {
  it("centres a chapter line and keeps the heading beneath it", () => {
    const { pdf } = markdownToPdf('<p class="chapter-number">Chapter 1</p>\n\n# The Title {-}\n\nHello.\n');
    expect(placed(pdf, "Chapter 1")).toEqual({ x: "276.02", y: "702.45" });
    expect(placed(pdf, "The Title")).toEqual({ x: "72.00", y: "666.05" });
    expect(placed(pdf, "Hello.")).toEqual({ x: "72.00", y: "645.05" });
    expect(pdf).toContain("/F2 24 Tf");
    expect(pdf).not.toContain("{-}");
    expect(pdf).toMatch(/BT \/F1 9 Tf 303\.50 40 Td \(1\) Tj/);
  });

  it("numbers ordered lists, bullets the others, and indents quotes", () => {
    const { pdf } = markdownToPdf("- alpha\n- beta\n\n1. one\n2. two\n\n3. third\n\n> quoted line\n");
    expect(pdf).toContain("(\\225) Tj");
    expect(placed(pdf, "alpha")).toEqual({ x: "94.00", y: expect.any(String) });
    expect(placed(pdf, "1.")).toEqual({ x: "80.00", y: expect.any(String) });
    expect(placed(pdf, "2.")?.x).toBe("80.00");
    expect(placed(pdf, "3.")?.x).toBe("80.00");
    expect(placed(pdf, "quoted line")).toEqual({ x: "90.00", y: expect.any(String) });
    expect(pdf).toContain("/BaseFont /Symbol >>");
    expect(pdf).toContain("/BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  });

  it("sets a table header in bold and the body rows in regular", () => {
    const { pdf } = markdownToPdf("| Head | Tail |\n| ---- | ---- |\n| one | two |\n| three | four |\n");
    const rows = shown(pdf).filter((piece) => piece.text !== "1").map((piece) => `${piece.font}:${piece.text}`);
    expect(rows).toEqual(["F2:Head | Tail", "F1:one | two", "F1:three | four"]);
  });

  it("indents note text and numbers the notes of each chapter", () => {
    const first = node("section", { id: "a", title: "A", unit: "chapter" }, "Alpha.[^1]\n\n[^1]: Alpha note.\n");
    const second = node("section", { id: "b", title: "B", unit: "chapter" }, "Beta.[^1]\n\n[^1]: Beta note.\n");
    const { pdf } = exportPdf([first, second]);
    expect(placed(pdf, "1.")).toEqual({ x: "72.00", y: expect.any(String) });
    expect(placed(pdf, "Alpha note.")).toEqual({ x: "86.00", y: expect.any(String) });
    expect(placed(pdf, "Beta.[1]")).toEqual({ x: "72.00", y: expect.any(String) });
    expect(shown(pdf).filter((piece) => piece.text === "1.")).toHaveLength(2);
  });

  it("draws the winansi edges, the raised digits, and the widths that decide a wrap", () => {
    const marks = markdownToPdf("a~b \u00a0\u00ff\u2014\u20ac 4\u2074 9\u2079\n");
    expect(marks.warnings).toEqual([]);
    expect(marks.pdf).toContain("(a~b ");
    expect(marks.pdf).toContain("\\240");
    expect(marks.pdf).toContain("\\377");
    expect(marks.pdf).toContain("\\227");
    expect(marks.pdf).toContain("\\200");
    expect(marks.pdf).toContain("Ts (4) Tj");
    expect(marks.pdf).toContain("Ts (9) Tj");
    expect(marks.pdf).not.toContain("NaN");

    const tildes = markdownToPdf("z " + "~".repeat(73) + "\n");
    expect(shown(tildes.pdf).filter((piece) => piece.text.includes("~")).map((piece) => piece.text.length)).toEqual([72, 1]);

    const spaces = ("ii ".repeat(50)).trim();
    expect(shown(markdownToPdf(spaces + "\n").pdf).filter((piece) => piece.text.includes("ii")).map((piece) => piece.text)).toEqual([spaces]);

    const zeros = shown(markdownToPdf("`" + "0".repeat(71) + "`\n").pdf).filter((piece) => piece.font === "F3");
    expect(zeros.map((piece) => piece.text.length)).toEqual([70, 1]);

    const pi = shown(markdownToPdf("\u03c0".repeat(77) + "\n").pdf).filter((piece) => piece.font === "F6");
    expect(pi.map((piece) => piece.text)).toEqual(["p".repeat(77)]);
    const cap = shown(markdownToPdf("\u03a0".repeat(70) + "\n").pdf).filter((piece) => piece.font === "F6");
    expect(cap.map((piece) => piece.text.length)).toEqual([69, 1]);

    const bold = shown(markdownToPdf("**" + "m".repeat(50) + "**\n").pdf).filter((piece) => piece.text.includes("m"));
    expect(bold.map((piece) => piece.text.length)).toEqual([47, 3]);
  });

  it("does not leave the last line of a code block alone on the next page", () => {
    const lines = Array.from({ length: 54 }, (_, i) => `L${String(i).padStart(2, "0")}`);
    const result = markdownToPdf("Intro.\n\n```\n" + lines.join("\n") + "\n```\n");
    const counts = [...result.pdf.matchAll(/stream\n([\s\S]*?)endstream/g)].map((match) => (match[1].match(/\(L\d+\) Tj/g) ?? []).length);
    expect(counts).toEqual([52, 2]);
  });

  it("keeps a one-character code line", () => {
    const { pdf } = markdownToPdf("```\nZ\n```\n");
    expect(pdf).toContain("(Z) Tj");
  });

  it("gives a second-level heading more room above it than a third-level one", () => {
    const { pdf } = markdownToPdf("Before.\n\n## Second level\n\n### Third level\n");
    expect(placed(pdf, "Before.")).toEqual({ x: "72.00", y: "705.00" });
    expect(placed(pdf, "Second level")).toEqual({ x: "72.00", y: "653.35" });
    expect(placed(pdf, "Third level")).toEqual({ x: "72.00", y: "613.75" });
    expect(pdf).toContain("/F2 19 Tf");
    expect(pdf).toContain("/F2 16 Tf");
  });
});

