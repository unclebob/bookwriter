import { describe, expect, it } from "vitest";
import { parsePictureAttrs, takePictureAttrs } from "./pictureAttrs";

describe("picture attributes", () => {
  it("reads width, height, and a left or right float from one block", () => {
    expect(parsePictureAttrs("width=35% float=right")).toEqual({
      width: "35%",
      height: null,
      float: "right",
    });
    expect(parsePictureAttrs("float=left height=8cm width=40%")).toEqual({
      width: "40%",
      height: "8cm",
      float: "left",
    });
  });

  it("ignores a float that is not left or right, and leaves other fields", () => {
    expect(parsePictureAttrs("width=50% float=sideways")).toEqual({
      width: "50%",
      height: null,
      float: null,
    });
    expect(parsePictureAttrs("float=center")).toEqual({ width: null, height: null, float: null });
    expect(parsePictureAttrs("")).toEqual({ width: null, height: null, float: null });
  });

  it("takes a leading attribute block and leaves the rest of the text", () => {
    expect(takePictureAttrs("{width=35% float=right} beside")).toEqual({
      attrs: { width: "35%", height: null, float: "right" },
      block: "width=35% float=right",
      length: "{width=35% float=right}".length,
    });
    expect(takePictureAttrs("no block")).toBeNull();
    expect(takePictureAttrs("{width=100%}")).toEqual({
      attrs: { width: "100%", height: null, float: null },
      block: "width=100%",
      length: "{width=100%}".length,
    });
  });
});
