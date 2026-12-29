import { describe, expect, it } from "vitest";

import { textChangeDiff } from "./textChangeDiff.js";
import { DIFF_MAX } from "./unifiedDiff.js";

const HEADER = "--- a/f.txt\n+++ b/f.txt\n";

function numbered(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `line ${index + 1}`);
}

describe("textChangeDiff", () => {
  it("shows a one-line edit of a large file as one small hunk with its real line numbers", () => {
    const lines = numbered(5000);
    const before = lines.join("\n") + "\n";
    lines[2499] = "changed";
    expect(textChangeDiff("f.txt", before, lines.join("\n") + "\n")).toEqual({
      diff: [
        `${HEADER}@@ -2497,7 +2497,7 @@`,
        " line 2497",
        " line 2498",
        " line 2499",
        "-line 2500",
        "+changed",
        " line 2501",
        " line 2502",
        " line 2503",
        "",
      ].join("\n"),
      truncated: false,
    });
  });

  it("keeps distant edits apart and joins near ones", () => {
    const lines = numbered(40);
    const before = lines.join("\n") + "\n";
    lines[4] = "A";
    lines[9] = "B";
    lines.splice(29, 1);
    const { diff } = textChangeDiff("f.txt", before, lines.join("\n") + "\n");
    expect(diff.match(/^@@.*$/gm)).toEqual(["@@ -2,12 +2,12 @@", "@@ -27,7 +27,6 @@"]);
  });

  it("draws a new file against /dev/null, with forward slashes in the path", () => {
    expect(textChangeDiff("C:\\a\\n.txt", null, "x\ny").diff).toBe(
      "--- /dev/null\n+++ b/C:/a/n.txt\n@@ -0,0 +1,2 @@\n+x\n+y\n\\ No newline at end of file\n",
    );
    expect(textChangeDiff("n.txt", null, "").diff).toContain("@@ -0,0 +0,0 @@ The file is empty");
  });

  it("says in words when only the line endings change", () => {
    const { diff } = textChangeDiff("f.txt", "a\r\nb\r\n", "a\nb\n");
    expect(diff).toBe(`${HEADER}@@ -1,2 +1,2 @@ Only line endings change, from CRLF to LF\n`);
    expect(textChangeDiff("f.txt", "a\r\nb\nc\n", "a\nb\r\nc\n").diff).toContain(
      "@@ Only line endings change\n",
    );
  });

  it("says in words when only the newline at the end of the file changes", () => {
    expect(textChangeDiff("f.txt", "a\nb\n", "a\nb").diff).toBe(
      `${HEADER}@@ -1,2 +1,2 @@ Only the newline at the end of the file is removed\n` +
        " a\n-b\n+b\n\\ No newline at end of file\n",
    );
    expect(textChangeDiff("f.txt", "b", "b\n").diff).toContain(
      "@@ Only the newline at the end of the file is added\n",
    );
  });

  it("puts a remark before what it has to say itself", () => {
    expect(textChangeDiff("f.txt", "a\n", "b\n", "Replaces the file").diff).toContain(
      "@@ Replaces the file\n-a",
    );
    expect(textChangeDiff("f.txt", "a\r\n", "a\n", "Replaces the file").diff).toContain(
      "@@ Replaces the file. Only line endings change, from CRLF to LF\n",
    );
  });

  it("says that line endings change next to a real edit", () => {
    const { diff } = textChangeDiff("f.txt", "a\r\nb\r\n", "a\nB\n");
    expect(diff).toBe(`${HEADER}@@ -1,2 +1,2 @@ Line endings change from CRLF to LF\n a\n-b\n+B\n`);
    expect(textChangeDiff("f.txt", "a\r\nb\r\n", "a\r\nx\nb\r\n").diff).toContain(
      "@@ Line endings change from CRLF to mixed\n",
    );
  });

  it("says when nothing changes", () => {
    expect(textChangeDiff("f.txt", "a\n", "a\n").diff).toBe(
      `${HEADER}@@ -1,1 +1,1 @@ The text does not change\n`,
    );
  });

  it("shows the start of both sides when a whole large file is replaced", () => {
    const before = numbered(9000).join("\n");
    const after = Array.from({ length: 9000 }, (_, index) => `other text ${index}`).join("\n");
    const { diff, truncated } = textChangeDiff("f.txt", before, after);
    expect(truncated).toBe(true);
    expect(diff.length).toBeLessThanOrEqual(DIFF_MAX);
    expect(diff).toContain("\n-line 1\n");
    expect(diff).toContain("\n+other text 0\n");
    expect(diff).toMatch(/ added lines left out\n/);
  });

  it("lets the new text be rebuilt from the diff for random edits", () => {
    const random = seeded(20261226);
    let hunks = 0;
    for (let round = 0; round < 600; round += 1) {
      const before = randomText(random);
      const after = random() < 0.1 ? randomText(random) : edited(before, random);
      const { diff, truncated } = textChangeDiff("f.txt", before, after);
      expect(truncated).toBe(false);
      expect(applied(before, diff)).toBe(after.replaceAll("\r\n", "\n"));
      const sameWords = before.replaceAll("\r\n", "\n") === after.replaceAll("\r\n", "\n");
      if (sameWords && before !== after) expect(diff).toContain("Only line endings change");
      hunks += diff.match(/^@@/gm)?.length ?? 0;
    }
    expect(hunks).toBeGreaterThan(600);
  });
});

/** Applies a unified diff the way `patch` does, checking every context and removed line. */
function applied(before: string, diff: string): string {
  const old = before.replaceAll("\r\n", "\n").match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const result: string[] = [];
  let at = 0;
  let last = "";
  for (const line of diff.split("\n").slice(2, -1)) {
    const header = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/.exec(line);
    if (header !== null) {
      const from = Number(header[2]) === 0 ? Number(header[1]) : Number(header[1]) - 1;
      while (at < from) result.push(old[at++] ?? "");
      expect(result).toHaveLength(
        Number(header[4]) === 0 ? Number(header[3]) : Number(header[3]) - 1,
      );
      continue;
    }
    if (line.startsWith("\\")) {
      if (last === "-") expect(old[at - 1]?.endsWith("\n")).toBe(false);
      else result.push((result.pop() ?? "").replace(/\n$/, ""));
      continue;
    }
    last = line.charAt(0);
    if (last !== "+") {
      expect(old[at]?.replace(/\n$/, "")).toBe(line.slice(1));
      at += 1;
    }
    if (last !== "-") result.push(`${line.slice(1)}\n`);
  }
  while (at < old.length) result.push(old[at++] ?? "");
  return result.join("");
}

function randomText(random: () => number): string {
  const words = ["", "a", "b", "}", "  x = 1;", "+plus", "-minus", "\\ back", "@@ -1,1 +1,1 @@"];
  const newline = random() < 0.3 ? "\r\n" : "\n";
  const text = Array.from(
    { length: Math.floor(random() * 60) },
    () => words[Math.floor(random() * words.length)] ?? "",
  ).join(newline);
  return random() < 0.7 ? text + newline : text;
}

function edited(text: string, random: () => number): string {
  const lines = text.split("\n");
  for (let edit = Math.floor(random() * 5); edit >= 0; edit -= 1) {
    const at = Math.floor(random() * lines.length);
    const kind = random();
    if (kind < 0.4) lines.splice(at, 1 + Math.floor(random() * 3));
    else if (kind < 0.8) lines.splice(at, 0, `new ${Math.floor(random() * 3)}`);
    else lines[at] = (lines[at] ?? "").replace(/\r$/, "");
  }
  return lines.join("\n");
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}
