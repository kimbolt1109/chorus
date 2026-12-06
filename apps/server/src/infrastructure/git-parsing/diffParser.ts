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

function kindOf(letter: string): DiffKind {
  if (letter === "A") return "add";
  if (letter === "D") return "delete";
  return "modify";
}
