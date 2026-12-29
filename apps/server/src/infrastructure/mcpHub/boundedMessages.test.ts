import { describe, expect, it } from "vitest";

import { BoundedMessages } from "./boundedMessages.js";

const LIMIT = 200;

/** The lines that come out when the text arrives in pieces of this size. */
function read(text: string, pieceLength = 7): string[] {
  const messages = new BoundedMessages(LIMIT);
  const lines: string[] = [];
  for (let at = 0; at < text.length; at += pieceLength) {
    lines.push(...messages.add(text.slice(at, at + pieceLength)));
  }
  return [...lines, ...messages.end()];
}

const long = "x".repeat(LIMIT);
const tooLong = (id: string | number) => ({
  jsonrpc: "2.0",
  id,
  error: { code: -32000, message: expect.stringContaining("larger than") as string },
});

describe("BoundedMessages", () => {
  it("passes messages within the limit on unchanged", () => {
    const small = JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} });
    expect(read(`${small}\n${small}`)).toEqual([small, small]);
  });

  it("turns an answer that is too long into an error for its call, and goes on", () => {
    const answer = { jsonrpc: "2.0", id: 41, result: { content: [{ text: long }] } };
    const next = JSON.stringify({ jsonrpc: "2.0", id: 42, result: {} });
    const lines = read(`${JSON.stringify(answer)}\n${next}\n`);
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      tooLong(41),
      JSON.parse(next),
    ]);
  });

  it.each([1, 7, 1000])("finds the id wherever it stands, in pieces of %i", (pieceLength) => {
    const tricky = {
      result: { id: 1, text: `{"id": 2} \\" , "id": 3 ${long}`, nested: [{ id: 4 }] },
      note: '"id":5,}]',
      jsonrpc: "2.0",
      id: "call-6",
    };
    const spaced = JSON.stringify(tricky, null, 1).replaceAll("\n", " ");
    for (const text of [JSON.stringify(tricky), spaced]) {
      expect(read(text, pieceLength).map((line) => JSON.parse(line) as unknown)).toEqual([
        tooLong("call-6"),
      ]);
    }
  });

  it("drops a notification or a request that is too long", () => {
    const params = { text: long };
    expect(read(JSON.stringify({ jsonrpc: "2.0", method: "notifications/x", params }))).toEqual([]);
    expect(read(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "x", params }))).toEqual([]);
    expect(read(long + long)).toEqual([]);
  });
});
