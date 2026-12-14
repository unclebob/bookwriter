import { describe, expect, it } from "vitest";
import type { Header, TreeNode } from "../internals/model";
import { headerIsOpen, placeHeader } from "./placeHeader";

const header: Header = {
  id: "inward",
  title: "Inward",
  synopsis: "Old",
  status: "draft",
  role: "body",
  unit: "text",
};

function section(id: string): TreeNode {
  return {
    kind: "section",
    header: { ...header, id, title: id },
    body: "",
    prefix: "010",
    slug: id,
    dir: "/book/manuscript",
    entryName: `010-${id}.md`,
    children: [],
  };
}

describe("restored headers", () => {
  it("writes the header onto the named section and ignores an unknown id", () => {
    const inward = section("inward");
    const other = section("other");
    const next = { ...inward.header, synopsis: "Next" };
    expect(placeHeader([inward, other], "missing", next)).toBeNull();
    expect(inward.header.synopsis).toBe("Old");
    expect(placeHeader([inward, other], "inward", next)?.header.synopsis).toBe("Next");
    expect(other.header.synopsis).toBe("Old");
  });

  it("refreshes the header form only for the open section", () => {
    expect(headerIsOpen(null, "inward")).toBe(false);
    expect(headerIsOpen(null, "")).toBe(false);
    expect(headerIsOpen("inward", "inward")).toBe(true);
    expect(headerIsOpen("inward", "other")).toBe(false);
    expect(headerIsOpen("", "")).toBe(true);
  });
});
