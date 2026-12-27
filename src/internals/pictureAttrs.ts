/** Attributes a writer may put after a picture: `{width=35% height=8cm float=right}`. */

export type PictureFloat = "left" | "right";

export type PictureAttrs = {
  width: string | null;
  height: string | null;
  float: PictureFloat | null;
};

export type TakenPictureAttrs = {
  attrs: PictureAttrs;
  block: string;
  length: number;
};

const BLOCK = /^\{([^{}]*)\}/;

function namedAttr(block: string, name: string): string | null {
  const found = new RegExp(`(?:^|\\s)${name}=(\\S+)`).exec(block);
  return found ? found[1] : null;
}

function floatSide(value: string | null): PictureFloat | null {
  return value === "left" || value === "right" ? value : null;
}

/** Read width, height, and float from the inside of a `{…}` block. Unknown values are left out. */
export function parsePictureAttrs(block: string): PictureAttrs {
  return {
    width: namedAttr(block, "width"),
    height: namedAttr(block, "height"),
    float: floatSide(namedAttr(block, "float")),
  };
}

/** A leading `{…}` block, or null when `text` does not start with one. */
export function takePictureAttrs(text: string): TakenPictureAttrs | null {
  const match = BLOCK.exec(text);
  if (!match) return null;
  return { attrs: parsePictureAttrs(match[1]), block: match[1], length: match[0].length };
}
