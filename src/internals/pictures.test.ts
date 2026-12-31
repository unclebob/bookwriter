import { access, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeFs } from "../nodeFs";
import {
  normalizePath,
  pictureUrl,
  pictureVersions,
  placePicture,
  relativeToBook,
  resolvePictureSources,
  versionsDiffer,
} from "./pictures";
import { renderSection } from "../ui/preview";
import type { TreeNode } from "./model";

function section(body: string): TreeNode {
  return {
    kind: "section",
    header: { id: "inward", title: "Inward", synopsis: "", status: "draft", role: "body" },
    body,
    prefix: "010",
    slug: "inward",
    dir: "",
    entryName: "010-inward.md",
    children: [],
  };
}

async function gone(path: string): Promise<boolean> {
  try {
    await access(path);
    return false;
  } catch {
    return true;
  }
}

describe("pictures", () => {
  it("moves a file into the book and records a path from the book folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-book-"));
    const outside = await mkdtemp(join(tmpdir(), "bookwriter-pic-"));
    const source = join(outside, "bridge.jpg");
    await writeFile(source, Buffer.from([0xff, 0xd8, 0x01]));
    const fs = nodeFs();

    const relative = await placePicture(fs, root, source);

    expect(relative).toBe("images/bridge.jpg");
    expect(relative.startsWith("/")).toBe(false);
    expect(relative.includes(outside)).toBe(false);
    expect(await gone(source)).toBe(true);
    expect(await readFile(join(root, relative))).toEqual(Buffer.from([0xff, 0xd8, 0x01]));
  });

  it("keeps a file already in images and suffixes a name that is taken", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-book-"));
    const fs = nodeFs();
    await fs.mkdir(join(root, "images"));
    await writeFile(join(root, "images", "kept.jpg"), "kept");
    await writeFile(join(root, "images", "bridge.jpg"), "first");

    const kept = await placePicture(fs, root, join(root, "images", "kept.jpg"));
    expect(kept).toBe("images/kept.jpg");
    expect(await readFile(join(root, "images", "kept.jpg"), "utf8")).toBe("kept");
    expect(await gone(join(root, "images", "kept-2.jpg"))).toBe(true);

    const outside = await mkdtemp(join(tmpdir(), "bookwriter-pic-"));
    const source = join(outside, "bridge.jpg");
    await writeFile(source, "second");
    const relative = await placePicture(fs, root, source);
    expect(relative).toBe("images/bridge-2.jpg");
    expect(await readFile(join(root, "images", "bridge.jpg"), "utf8")).toBe("first");
    expect(await readFile(join(root, relative), "utf8")).toBe("second");
  });

  it("refuses a file that is not a picture", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-book-"));
    const outside = await mkdtemp(join(tmpdir(), "bookwriter-pic-"));
    const source = join(outside, "chapter.md");
    await writeFile(source, "prose");
    await expect(placePicture(nodeFs(), root, source)).rejects.toThrow("Choose a picture file.");
    expect(await readFile(source, "utf8")).toBe("prose");
  });

  it("counts a picture path from the book, including one written with a leading slash", () => {
    expect(relativeToBook("/books/novel", "/books/novel/images/bridge.jpg")).toBe("images/bridge.jpg");
    expect(relativeToBook("/books/novel", "/books/novel")).toBeNull();
    expect(relativeToBook("/books/novel", "/tmp/bridge.jpg")).toBeNull();
    expect(relativeToBook("/", "/images/bridge.jpg")).toBe("images/bridge.jpg");
    expect(relativeToBook("/", "images/bridge.jpg")).toBeNull();
    expect(relativeToBook("/", "/")).toBeNull();

    const html = renderSection(section("![Bridge](images/bridge.jpg)\n"), []).html;
    const shown = resolvePictureSources(html, (relative) => `book:///${relative}`);
    expect(shown).toContain('src="book:///images/bridge.jpg"');

    const rooted = resolvePictureSources(`<img src="/images/bridge.jpg" alt="Bridge">`, (relative) => `book:///${relative}`);
    expect(rooted).toContain('src="book:///images/bridge.jpg"');

    const remote = resolvePictureSources(`<img src="https://example.com/a.jpg" alt="A">`, () => "NO");
    expect(remote).toContain('src="https://example.com/a.jpg"');

    const escaped = resolvePictureSources(`<img src="../secret.jpg" alt="x">`, () => "NO");
    expect(escaped).not.toContain("NO");
    expect(escaped).not.toContain("src=");

    const coded = renderSection(section("A mark is `![x](images/a.jpg)`.\n"), []).html;
    expect(resolvePictureSources(coded, () => "NO")).not.toContain("NO");
  });

  it("collapses a parent segment and keeps a path that is still above the root", () => {
    expect(normalizePath("books/..")).toBe("");
    expect(normalizePath("/books/..")).toBe("/");
    expect(normalizePath("../../secret.jpg")).toBe("../../secret.jpg");
  });

  it("suffixes a one-letter name, and a name whose first suffix is taken", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-book-"));
    const outside = await mkdtemp(join(tmpdir(), "bookwriter-pic-"));
    const fs = nodeFs();
    await fs.mkdir(join(root, "images"));
    await writeFile(join(root, "images", "a.jpg"), "first");
    await writeFile(join(root, "images", "bridge.jpg"), "b1");
    await writeFile(join(root, "images", "bridge-2.jpg"), "b2");
    await writeFile(join(outside, "a.jpg"), "second");
    await writeFile(join(outside, "bridge.jpg"), "b3");

    expect(await placePicture(fs, root, join(outside, "a.jpg"))).toBe("images/a-2.jpg");
    expect(await placePicture(fs, root, join(outside, "bridge.jpg"))).toBe("images/bridge-3.jpg");
  });

  it("refuses a bare name, a leading-dot name, and a directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-book-"));
    const outside = await mkdtemp(join(tmpdir(), "bookwriter-pic-"));
    const fs = nodeFs();
    await writeFile(join(outside, "notes"), "x");
    await writeFile(join(outside, ".jpg"), "x");
    await fs.mkdir(join(outside, "pic.jpg"));

    await expect(placePicture(fs, root, join(outside, "notes"))).rejects.toThrow("Choose a picture file.");
    await expect(placePicture(fs, root, join(outside, ".jpg"))).rejects.toThrow("Choose a picture file.");
    await expect(placePicture(fs, root, join(outside, "pic.jpg"))).rejects.toThrow("Choose a picture file.");
  });

  it("shows a replaced picture under the same name as a new URL, and keeps an unchanged picture's URL", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-book-"));
    const fs = nodeFs();
    await fs.mkdir(join(root, "images"));
    const picture = join(root, "images", "rafael-heredia-2028.jpg");
    await writeFile(picture, "first-picture");
    await writeFile(join(root, "images", "kept.jpg"), "kept-picture");
    await writeFile(join(root, "images", "notes.txt"), "not a picture");

    const before = await pictureVersions(fs, root);
    const html = renderSection(section("![Rafael](images/rafael-heredia-2028.jpg)\n\n![Kept](images/kept.jpg)\n"), []).html;
    const shownBefore = resolvePictureSources(html, (relative) =>
      pictureUrl(`asset://localhost/${relative}`, before.get(relative)),
    );
    expect(shownBefore).toContain(`src="${pictureUrl("asset://localhost/images/rafael-heredia-2028.jpg", before.get("images/rafael-heredia-2028.jpg"))}"`);
    expect(before.has("images/notes.txt")).toBe(false);

    await writeFile(picture, "second-picture-bytes");
    await utimes(picture, new Date("2026-12-31T12:00:00Z"), new Date("2026-12-31T12:00:00Z"));
    const after = await pictureVersions(fs, root);
    const shownAfter = resolvePictureSources(html, (relative) =>
      pictureUrl(`asset://localhost/${relative}`, after.get(relative)),
    );

    expect(after.get("images/rafael-heredia-2028.jpg")).not.toBe(before.get("images/rafael-heredia-2028.jpg"));
    expect(after.get("images/kept.jpg")).toBe(before.get("images/kept.jpg"));
    expect(shownAfter).not.toBe(shownBefore);
    expect(shownAfter).toContain(`src="${pictureUrl("asset://localhost/images/rafael-heredia-2028.jpg", after.get("images/rafael-heredia-2028.jpg"))}"`);
    expect(shownAfter).toContain(`src="${pictureUrl("asset://localhost/images/kept.jpg", before.get("images/kept.jpg"))}"`);
    expect(versionsDiffer(before, after)).toBe(true);
    expect(versionsDiffer(after, await pictureVersions(fs, root))).toBe(false);
  });

  it("treats a missing images folder as no pictures, and notices a picture that appears or leaves", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-book-"));
    const fs = nodeFs();
    expect(await pictureVersions(fs, root)).toEqual(new Map());

    await fs.mkdir(join(root, "images"));
    await writeFile(join(root, "images", "bridge.jpg"), "bridge");
    const present = await pictureVersions(fs, root);
    expect([...present.keys()]).toEqual(["images/bridge.jpg"]);

    await fs.remove(join(root, "images", "bridge.jpg"));
    const gone = await pictureVersions(fs, root);
    expect(gone.size).toBe(0);
    expect(versionsDiffer(present, gone)).toBe(true);
  });

  it("puts the version after the asset URL so the path stays the file", () => {
    expect(pictureUrl("asset://localhost/%2Fbooks%2Fimages%2Fa.jpg", "12-4")).toBe(
      "asset://localhost/%2Fbooks%2Fimages%2Fa.jpg?v=12-4",
    );
    expect(pictureUrl("asset://localhost/%2Fbooks%2Fimages%2Fa.jpg", undefined)).toBe(
      "asset://localhost/%2Fbooks%2Fimages%2Fa.jpg",
    );
  });
});
