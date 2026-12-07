import type { Diff, DiffFile } from "@chorus/core";

import type { DiffOptions } from "@/domain/git/workspaceGit.js";
import { GitError } from "@/infrastructure/git-core/gitError.js";

type DiffKind = DiffFile["kind"];

export interface DiffEntry {
  path: string;
  oldPath?: string;
  kind: DiffKind;
  additions: number;
  deletions: number;
  binary: boolean;
}

const DEFAULT_MAX_FILE_BYTES = 256 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 4 * 1024 * 1024;

const NUMSTAT_ENTRY = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/;
const PATCH_HEADER = /^(?=diff --git )/m;

/** Parses `git diff --raw --numstat -z`: the raw block gives paths and kinds, the numstat block the counts. */
export function parseDiffSummary(output: string): DiffEntry[] {
  const tokens = output.split("\0");
  const raw: Array<Pick<DiffEntry, "path" | "oldPath" | "kind">> = [];
  let index = 0;
  while ((tokens[index] ?? "").startsWith(":")) {
    const letter = (tokens[index] ?? "").trim().split(/\s+/).pop()?.slice(0, 1) ?? "M";
    index += 1;
    if (letter === "R") {
      raw.push({ oldPath: tokens[index] ?? "", path: tokens[index + 1] ?? "", kind: "rename" });
      index += 2;
    } else {
      raw.push({ path: tokens[index] ?? "", kind: kindOf(letter) });
      index += 1;
    }
  }
  const entries: DiffEntry[] = [];
  while (index < tokens.length && (tokens[index] ?? "") !== "") {
    const match = NUMSTAT_ENTRY.exec(tokens[index] ?? "");
    if (match === null) throw new GitError("git diff printed an unexpected line");
    index += match[3] === "" ? 3 : 1;
    const base = raw[entries.length];
    if (base === undefined) throw new GitError("git diff counts do not match its file list");
    const binary = match[1] === "-" || match[2] === "-";
    entries.push({
      ...base,
      additions: binary ? 0 : Number(match[1]),
      deletions: binary ? 0 : Number(match[2]),
      binary,
    });
  }
  if (entries.length !== raw.length) {
    throw new GitError("git diff counts do not match its file list");
  }
  return entries;
}

/**
 * Splits `git diff` output into one text per file, in the order of the summary. A type change is
 * printed as two sections under one header; those are joined.
 */
export function splitPatches(output: string): string[] {
  const patches: string[] = [];
  let lastHeader = "";
  for (const section of output.split(PATCH_HEADER)) {
    if (section === "") continue;
    const header = section.slice(0, section.indexOf("\n"));
    if (patches.length > 0 && header === lastHeader) {
      patches[patches.length - 1] += section;
    } else {
      patches.push(section);
      lastHeader = header;
    }
  }
  return patches;
}

/**
 * Combines the summary with per-file patches under the size limits (defaults: 256 KiB per file,
 * 4 MiB in total). Binary files carry no patch.
 * `patches` is null when the patch text was too large to read; every text file is then truncated.
 */
export function buildDiff(
  baseRef: string | null,
  entries: DiffEntry[],
  patches: string[] | null,
  limits: DiffOptions = {},
): Diff {
  const maxFileBytes = limits.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  if (patches !== null && patches.length !== entries.length) {
    throw new GitError("git diff patches do not match its file list");
  }
  let remaining = limits.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const files = entries.map((entry, index): DiffFile => {
    if (entry.binary) return { ...entry, patch: "", truncated: false };
    if (patches === null) return { ...entry, patch: "", truncated: true };
    const full = patches[index] ?? "";
    const kept = truncateBytes(full, Math.max(0, Math.min(maxFileBytes, remaining)));
    remaining -= Buffer.byteLength(kept.text);
    return { ...entry, patch: kept.text, truncated: kept.truncated };
  });
  return { baseRef, files };
}

/** Cuts `text` to at most `maxBytes` of UTF-8 at a line boundary; nothing is kept when not even one line fits. */
export function truncateBytes(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text) <= maxBytes) return { text, truncated: false };
  const head = Buffer.from(text).subarray(0, maxBytes).toString("utf8");
  return { text: head.slice(0, head.lastIndexOf("\n") + 1), truncated: true };
}

/**
 * One `DiffFile` per file of a plain unified diff, as `gh pr diff` prints it: paths and kinds come
 * from the section headers, counts from the `+`/`-` lines, and the same size limits apply.
 */
export function parsePatchFiles(output: string, limits: DiffOptions = {}): DiffFile[] {
  const patches = splitPatches(output);
  return buildDiff(null, patches.map(entryOfPatch), patches, limits).files;
}

function entryOfPatch(patch: string): DiffEntry {
  const { header, hunks } = splitHeaderAndHunks(patch);
  const path = pathOfPatch(header);
  const kind = kindOfPatch(header);
  const oldPath = kind === "rename" ? oldPathOfPatch(header) : undefined;
  const additions = countLines(hunks, "+");
  const deletions = countLines(hunks, "-");
  return {
    path,
    ...(oldPath !== undefined && oldPath !== "" ? { oldPath } : {}),
    kind,
    additions,
    deletions,
    binary: /^Binary files .* differ$/m.test(header) || /^GIT binary patch$/m.test(header),
  };
}

function splitHeaderAndHunks(patch: string): { header: string; hunks: string } {
  const match = /^@@ /m.exec(patch);
  if (match === null) return { header: patch, hunks: "" };
  return { header: patch.slice(0, match.index), hunks: patch.slice(match.index) };
}

function pathOfPatch(header: string): string {
  const renameTo = /^rename to (.+)$/m.exec(header)?.[1];
  if (renameTo !== undefined) return stripPathPrefix(renameTo, "b/");
  const added = /^\+\+\+ (.+)$/m.exec(header)?.[1];
  if (added !== undefined && added !== "/dev/null") return stripPathPrefix(added, "b/");
  const removed = /^--- (.+)$/m.exec(header)?.[1];
  if (removed !== undefined && removed !== "/dev/null") return stripPathPrefix(removed, "a/");
  const gitHeader = /^diff --git (.+) (.+)$/m.exec(header)?.[2];
  return gitHeader === undefined ? "" : stripPathPrefix(gitHeader, "b/");
}

function oldPathOfPatch(header: string): string | undefined {
  const renameFrom = /^rename from (.+)$/m.exec(header)?.[1];
  if (renameFrom !== undefined) return stripPathPrefix(renameFrom, "a/");
  const removed = /^--- (.+)$/m.exec(header)?.[1];
  if (removed !== undefined && removed !== "/dev/null") return stripPathPrefix(removed, "a/");
  return undefined;
}

function stripPathPrefix(value: string, prefix: string): string {
  const unquoted = unquoteGitPath(value.trim());
  return unquoted.startsWith(prefix) ? unquoted.slice(prefix.length) : unquoted;
}

/** git C-quotes a path with spaces or non-ASCII UTF-8 bytes; octal sequences are decoded as UTF-8 bytes. */
function unquoteGitPath(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"') || value.length < 2) return value;
  const inner = value.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] ?? "";
    if (ch === "\\" && i + 1 < inner.length) {
      const octal = /^[0-7]{1,3}/.exec(inner.slice(i + 1))?.[0];
      if (octal !== undefined) {
        bytes.push(Number.parseInt(octal, 8) & 0xff);
        i += octal.length;
        continue;
      }
      const next = inner[i + 1] ?? "";
      i += 1;
      for (const byte of Buffer.from(unescapeGitChar(next), "utf8")) bytes.push(byte);
      continue;
    }
    for (const byte of Buffer.from(ch, "utf8")) bytes.push(byte);
  }
  return Buffer.from(bytes).toString("utf8");
}

function unescapeGitChar(char: string): string {
  if (char === "t") return "\t";
  if (char === "n") return "\n";
  if (char === "r") return "\r";
  if (char === "b") return "\b";
  if (char === "f") return "\f";
  if (char === "a") return "\x07";
  if (char === "v") return "\x0b";
  return char;
}

function countLines(hunks: string, marker: "+" | "-"): number {
  if (hunks === "") return 0;
  let count = 0;
  let inHunk = false;
  for (const line of hunks.split("\n")) {
    if (line.startsWith("@@ ")) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith(marker)) count += 1;
  }
  return count;
}

function kindOfPatch(header: string): DiffKind {
  if (/^new file mode /m.test(header) || /^--- \/dev\/null$/m.test(header)) return "add";
  if (/^deleted file mode /m.test(header) || /^\+\+\+ \/dev\/null$/m.test(header)) return "delete";
  if (/^rename from /m.test(header)) return "rename";
  return "modify";
}

function kindOf(letter: string): DiffKind {
  if (letter === "A") return "add";
  if (letter === "D") return "delete";
  return "modify";
}
