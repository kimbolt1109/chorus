import { describe, expect, it } from "vitest";

import { decodeText, encodeText } from "./fileText.js";

const TEXT = "# Regeln\r\nPort 4173 für Tests\n";
const bytes = (...parts: Buffer[]): Buffer => Buffer.concat(parts);

describe("decodeText", () => {
  it.each([
    ["UTF-8", Buffer.from(TEXT)],
    ["UTF-8 with a mark", bytes(Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(TEXT))],
    ["UTF-16", bytes(Buffer.from([0xff, 0xfe]), Buffer.from(TEXT, "utf16le"))],
    [
      "UTF-16 with the high byte first",
      bytes(Buffer.from([0xfe, 0xff]), Buffer.from(TEXT, "utf16le").swap16()),
    ],
    ["an empty file", Buffer.alloc(0)],
  ])("reads %s and writes the same bytes back", (_name, file) => {
    const decoded = decodeText(file);
    expect(decoded?.text.replace(/^\uFEFF/, "")).toBe(file.length === 0 ? "" : TEXT);
    expect(decoded && encodeText(decoded).equals(file)).toBe(true);
  });

  it("writes added text in the encoding of the file", () => {
    const decoded = decodeText(bytes(Buffer.from([0xff, 0xfe]), Buffer.from("ä\n", "utf16le")));
    if (decoded === null) throw new Error("not decoded");
    expect(encodeText({ ...decoded, text: `${decoded.text}ö` })).toEqual(
      bytes(Buffer.from([0xff, 0xfe]), Buffer.from("ä\nö", "utf16le")),
    );
  });

  it.each([
    ["an old Windows encoding", Buffer.from("für", "latin1")],
    ["UTF-16 without a mark", Buffer.from("Port", "utf16le")],
    ["half a UTF-16 character", Buffer.from([0xff, 0xfe, 0x41])],
    ["a binary file", Buffer.from([0x50, 0x4b, 0x00, 0x04])],
  ])("does not guess at %s", (_name, file) => {
    expect(decodeText(file)).toBeNull();
  });
});
