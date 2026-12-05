import { describe, expect, it } from "vitest";

import { chunkText, STREAM_CHUNKS } from "./textChunks.js";

describe("chunkText", () => {
  it("returns no pieces for empty text", () => {
    expect(chunkText("")).toEqual([]);
  });

  it("joins back to exactly the original text", () => {
    const text = "Replay streams this sentence, with punctuation; and\nnew lines.\n";
    expect(chunkText(text).join("")).toBe(text);
  });

  it("uses at most the requested number of pieces, four by default", () => {
    const text = "word ".repeat(40);
    expect(chunkText(text).length).toBeLessThanOrEqual(STREAM_CHUNKS);
    expect(chunkText(text, 2).length).toBeLessThanOrEqual(2);
  });

  it("cuts after whitespace so words are not split", () => {
    const pieces = chunkText("alpha beta gamma delta epsilon zeta");
    for (const piece of pieces.slice(0, -1)) {
      expect(piece.endsWith(" ")).toBe(true);
    }
  });

  it("keeps an unbroken word whole in a single piece", () => {
    expect(chunkText("supercalifragilistic")).toEqual(["supercalifragilistic"]);
  });
});
