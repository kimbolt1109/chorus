import { appendFileSync, truncateSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile, appendFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { UsageFileCursor } from "@/domain/usage/externalUsage.js";

import { findUnread, listFilesUnder, readLines, type LineFilter } from "./jsonlTail.js";

/** One read block; a line or a character can lie across its end. */
const BLOCK = 1024 * 1024;

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chorus-tail-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function readSinceCursor(
  path: string,
  previous: UsageFileCursor | null,
  accept: LineFilter = () => true,
) {
  const part = await findUnread(path, previous);
  const lines: { text: string; offset: number }[] = [];
  const nextOffset = await readLines(path, part, accept, (text, offset) => {
    lines.push({ text, offset });
  });
  return { ...part, lines, nextOffset };
}

function readAppendedLines(path: string, offset: number, accept?: LineFilter) {
  return readSinceCursor(path, { path, size: 0, mtimeMs: 0, offset, carry: null }, accept);
}

describe("reading appended lines", () => {
  it("returns complete lines with their byte offsets", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\nbbb\n");

    const result = await readAppendedLines(path, 0);

    expect(result.lines).toEqual([
      { text: "aa", offset: 0 },
      { text: "bbb", offset: 3 },
    ]);
    expect(result.nextOffset).toBe(7);
    expect(result.size).toBe(7);
    expect(result.restarted).toBe(false);
  });

  it("leaves a half-written last line for the next pass", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\nbb");

    const first = await readAppendedLines(path, 0);
    expect(first.lines).toEqual([{ text: "aa", offset: 0 }]);
    expect(first.nextOffset).toBe(3);

    await appendFile(path, "b\n");
    const second = await readAppendedLines(path, first.nextOffset);
    expect(second.lines).toEqual([{ text: "bbb", offset: 3 }]);
    expect(second.nextOffset).toBe(7);
  });

  it("keeps only the lines the filter accepts, and still moves past the rest", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, 'skip me\n{"usage":1}\nskip too\n{"usage":2}\n');

    const result = await readAppendedLines(path, 0, (raw) => raw.includes('"usage"'));

    expect(result.lines).toEqual([
      { text: '{"usage":1}', offset: 8 },
      { text: '{"usage":2}', offset: 29 },
    ]);
    expect(result.nextOffset).toBe(41);
  });

  it("restarts from the beginning when the file became shorter than the offset", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\nbbb\n");

    const result = await readAppendedLines(path, 999);

    expect(result.restarted).toBe(true);
    expect(result.lines).toEqual([
      { text: "aa", offset: 0 },
      { text: "bbb", offset: 3 },
    ]);
    expect(result.nextOffset).toBe(7);
  });

  it("counts offsets in bytes, not characters", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "한\nx\n");

    const result = await readAppendedLines(path, 0);

    expect(result.lines).toEqual([
      { text: "한", offset: 0 },
      { text: "x", offset: 4 },
    ]);
    expect(result.nextOffset).toBe(6);
  });

  it("handles a line longer than one read chunk", async () => {
    const path = join(dir, "a.jsonl");
    const long = "x".repeat(300_000);
    await writeFile(path, `${long}\nshort\n`);

    const result = await readAppendedLines(path, 0);

    expect(result.lines).toHaveLength(2);
    expect(result.lines[0]?.text).toBe(long);
    expect(result.lines[1]).toEqual({ text: "short", offset: 300_001 });
  });

  it("accepts Windows line endings", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\r\nbb\r\n");

    const result = await readAppendedLines(path, 0);

    expect(result.lines).toEqual([
      { text: "aa", offset: 0 },
      { text: "bb", offset: 4 },
    ]);
    expect(result.nextOffset).toBe(8);
  });

  it("keeps a multi-byte character that is split across read chunks intact", async () => {
    const path = join(dir, "a.jsonl");
    const text = "한".repeat(100_000);
    await writeFile(path, `${text}\n`);

    const result = await readAppendedLines(path, 0);

    expect(result.lines[0]?.text).toBe(text);
    expect(result.nextOffset).toBe(300_001);
  });

  it("returns nothing and keeps the offset when nothing was appended", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\n");

    const result = await readAppendedLines(path, 3);

    expect(result.lines).toEqual([]);
    expect(result.nextOffset).toBe(3);
    expect(result.restarted).toBe(false);
  });

  it("does not return blank lines", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\n\n\r\nbb\n");

    const result = await readAppendedLines(path, 0);

    expect(result.lines.map((line) => line.text)).toEqual(["aa", "bb"]);
    expect(result.nextOffset).toBe(9);
  });
});

describe("reading since a cursor", () => {
  const cursorFor = (path: string, size: number, offset: number, mtimeMs: number) => ({
    path,
    size,
    mtimeMs,
    offset,
    carry: null,
  });

  it("reads from the start without a cursor", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\nbb\n");

    const result = await readSinceCursor(path, null);

    expect(result.lines.map((line) => line.text)).toEqual(["aa", "bb"]);
  });

  it("reads only what was appended after the cursor", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\n");
    const first = await readSinceCursor(path, null);
    await appendFile(path, "bb\n");

    const second = await readSinceCursor(
      path,
      cursorFor(path, first.size, first.nextOffset, first.mtimeMs),
    );

    expect(second.lines).toEqual([{ text: "bb", offset: 3 }]);
    expect(second.restarted).toBe(false);
  });

  it("starts over when the file shrank below its previous size but not below the offset", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\nbb\ncc\n");
    // The cursor stopped after "aa\n" (offset 3) in a 12-byte file; the file is now 9 bytes.
    const result = await readSinceCursor(path, cursorFor(path, 12, 3, Date.now()));

    expect(result.restarted).toBe(true);
    expect(result.lines.map((line) => line.text)).toEqual(["aa", "bb", "cc"]);
  });

  it("starts over when the file is older than the one the cursor saw", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\nbb\n");
    await utimes(path, new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));

    const result = await readSinceCursor(
      path,
      cursorFor(path, 3, 3, Date.parse("2026-06-01T00:00:00Z")),
    );

    expect(result.restarted).toBe(true);
    expect(result.lines.map((line) => line.text)).toEqual(["aa", "bb"]);
  });

  it("ignores a cursor that belongs to another file", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\nbb\n");

    const result = await readSinceCursor(path, cursorFor(join(dir, "other.jsonl"), 6, 6, 0));

    expect(result.lines.map((line) => line.text)).toEqual(["aa", "bb"]);
  });
});

describe("reading in blocks", () => {
  it("reads a line of several blocks between short ones", async () => {
    const path = join(dir, "a.jsonl");
    const long = `${"x".repeat(3 * BLOCK)}end`;
    await writeFile(path, `first\n${long}\nlast\n`);

    const result = await readAppendedLines(path, 0);

    expect(result.lines.map((line) => line.offset)).toEqual([0, 6, 6 + long.length + 1]);
    expect(result.lines[1]?.text === long).toBe(true);
    expect(result.lines[2]?.text).toBe("last");
  });

  it("leaves an unfinished last line of several blocks for the next pass", async () => {
    const path = join(dir, "a.jsonl");
    const long = "y".repeat(2 * BLOCK + 7);
    await writeFile(path, `first\n${long}`);

    const first = await readAppendedLines(path, 0);
    expect(first.lines).toEqual([{ text: "first", offset: 0 }]);
    expect(first.nextOffset).toBe(6);

    await appendFile(path, "\n");
    const second = await readAppendedLines(path, first.nextOffset);
    expect(second.lines.map((line) => line.text.length)).toEqual([long.length]);
  });

  it.each([
    ["the two bytes of a Windows line ending", BLOCK - 1, "\r\nnext\r\n", ["", "next"]],
    ["the bytes of one character", BLOCK - 1, "한\nnext\n", ["한", "next"]],
    ["a line ending and the next line", BLOCK - 1, "\nnext\n", ["", "next"]],
  ])("reads on when a block ends between %s", async (_name, filler, rest, endings) => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, `${"z".repeat(filler)}${rest}`);

    const { lines, nextOffset, size } = await readAppendedLines(path, 0);

    expect(lines.map((line) => line.text.replace(/^z+/, ""))).toEqual(endings);
    expect(nextOffset).toBe(size);
  });

  it("gives the lines a plain split gives, whatever their lengths", async () => {
    const path = join(dir, "a.jsonl");
    let seed = 7;
    const next = (limit: number) => (seed = (seed * 48_271) % 2_147_483_647) % limit;
    const written = Array.from({ length: 400 }, (_, index) => {
      const length = next(10) === 0 ? next(400_000) : next(3_000);
      return `${index}:${"é".repeat(length)}${next(2) === 0 ? "\r" : ""}`;
    });
    await writeFile(path, `${written.join("\n")}\n`);

    const { lines } = await readAppendedLines(path, 0);

    let offset = 0;
    const expected = written.map((text) => {
      const line = { text: text.replace(/\r$/, ""), offset };
      offset += Buffer.byteLength(text) + 1;
      return line;
    });
    expect(lines.length).toBe(expected.length);
    expect(lines.every((line, index) => line.text === expected[index]?.text)).toBe(true);
    expect(lines.map((line) => line.offset)).toEqual(expected.map((line) => line.offset));
  });

  it("leaves what is appended while it reads for the next pass", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\nbb\n");
    const part = await findUnread(path, null);
    const seen: string[] = [];

    const offset = await readLines(
      path,
      part,
      () => true,
      (text) => {
        seen.push(text);
        appendFileSync(path, "new\n");
      },
    );

    expect(seen).toEqual(["aa", "bb"]);
    const after = await readSinceCursor(path, { ...part, path, offset, carry: null });
    expect(after.lines.map((line) => line.text)).toEqual(["new", "new"]);
  });

  it("stops at the new end of a file that is cut while it reads, and starts over next time", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, `first\n${"x".repeat(2 * BLOCK)}\nlast\n`);
    const part = await findUnread(path, null);
    const seen: string[] = [];

    const offset = await readLines(
      path,
      part,
      () => true,
      (text) => {
        seen.push(text);
        truncateSync(path, 6);
      },
    );

    expect(seen).toEqual(["first"]);
    expect(offset).toBe(6);
    const after = await readSinceCursor(path, { ...part, path, offset, carry: null });
    expect(after.restarted).toBe(true);
    expect(after.lines).toEqual([{ text: "first", offset: 0 }]);
  });

  it("keeps two files apart that are read at the same time", async () => {
    const names = ["a", "b", "c"];
    for (const name of names) {
      await writeFile(join(dir, name), `${`${name.repeat(5_000)}\n`.repeat(700)}`);
    }

    const results = await Promise.all(names.map((name) => readAppendedLines(join(dir, name), 0)));

    for (const [index, { lines }] of results.entries()) {
      const expected = (names[index] ?? "").repeat(5_000);
      expect(lines).toHaveLength(700);
      expect(lines.every((line) => line.text === expected)).toBe(true);
    }
  });

  it("does not open a file that has nothing new", async () => {
    const path = join(dir, "a.jsonl");
    await writeFile(path, "aa\n");
    const first = await readSinceCursor(path, null);
    const part = await findUnread(path, { ...first, path, offset: first.nextOffset, carry: null });
    await rm(path);

    const offset = await readLines(
      path,
      part,
      () => true,
      () => undefined,
    );

    expect(offset).toBe(3);
  });
});

describe("listFilesUnder", () => {
  it("returns an empty list when the folder is missing", async () => {
    expect(await listFilesUnder(join(dir, "missing"), () => true)).toEqual([]);
  });

  it("walks every depth and keeps only accepted names, sorted", async () => {
    await mkdir(join(dir, "b", "deep"), { recursive: true });
    await writeFile(join(dir, "b", "deep", "two.jsonl"), "");
    await writeFile(join(dir, "a.jsonl"), "");
    await writeFile(join(dir, "b", "notes.txt"), "");

    const found = await listFilesUnder(dir, (name) => name.endsWith(".jsonl"));

    expect(found).toEqual([join(dir, "a.jsonl"), join(dir, "b", "deep", "two.jsonl")]);
  });
});
