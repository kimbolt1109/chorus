import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import type { UsageFileCursor } from "@/domain/usage/externalUsage.js";

const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

export interface TailLine {
  text: string;
  /** Byte offset of the line's first byte in the file. */
  offset: number;
}

export interface TailResult {
  lines: TailLine[];
  /** Byte offset just after the last complete line returned. */
  nextOffset: number;
  size: number;
  mtimeMs: number;
  /** True when the file was shorter than `fromOffset`, so reading restarted at 0. */
  restarted: boolean;
}

/**
 * Looks at a line's raw bytes to say whether it is wanted. A rejected line is never decoded or
 * kept, which is what keeps memory flat on transcripts of a gigabyte and more.
 */
export type LineFilter = (raw: Buffer) => boolean;

/**
 * Reads the complete lines found from `fromOffset` on. A last line without its newline is still
 * being written: it is left out and `nextOffset` stays before it, so the next pass reads it whole.
 * Blank lines and lines `accept` rejects are dropped but still advance `nextOffset`.
 */
export async function readAppendedLines(
  path: string,
  fromOffset: number,
  accept?: LineFilter,
): Promise<TailResult> {
  const { size, mtimeMs } = await stat(path);
  const restarted = fromOffset > size;
  const start = restarted ? 0 : fromOffset;
  const lines: TailLine[] = [];
  let lineStart = start;

  if (start < size) {
    const stream = createReadStream(path, { start, end: size - 1 });
    let pending: Buffer[] = [];
    let pendingBytes = 0;

    for await (const chunk of stream as AsyncIterable<Buffer>) {
      let from = 0;
      for (;;) {
        const newline = chunk.indexOf(NEWLINE, from);
        if (newline === -1) {
          if (from < chunk.length) {
            pending.push(chunk.subarray(from));
            pendingBytes += chunk.length - from;
          }
          break;
        }
        const piece = chunk.subarray(from, newline);
        const raw = pending.length === 0 ? piece : Buffer.concat([...pending, piece]);
        const text = accept === undefined || accept(raw) ? decodeLine(raw) : "";
        if (text !== "") lines.push({ text, offset: lineStart });
        lineStart += pendingBytes + piece.length + 1;
        pending = [];
        pendingBytes = 0;
        from = newline + 1;
      }
    }
  }

  return { lines, nextOffset: lineStart, size, mtimeMs, restarted };
}

/**
 * Reads what was appended since `previous`. A file that is shorter than it was, or older than the
 * one the cursor saw, was replaced: it is read again from the start and `restarted` says so.
 */
export async function readSinceCursor(
  path: string,
  previous: UsageFileCursor | null,
  accept?: LineFilter,
): Promise<TailResult> {
  const usable = previous !== null && previous.path === path ? previous : null;
  const first = await readAppendedLines(path, usable?.offset ?? 0, accept);
  if (usable === null || first.restarted) return first;
  if (first.size >= usable.size && first.mtimeMs >= usable.mtimeMs) return first;
  return { ...(await readAppendedLines(path, 0, accept)), restarted: true };
}

/** Every file under `root`, at any depth, whose name `accept` allows; `[]` when `root` is missing. */
export async function listFilesUnder(
  root: string,
  accept: (fileName: string) => boolean,
): Promise<string[]> {
  const found: string[] = [];
  await walk(root, accept, found);
  return found.sort();
}

async function walk(
  folder: string,
  accept: (fileName: string) => boolean,
  found: string[],
): Promise<void> {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch (error: unknown) {
    if (isMissing(error)) return;
    throw error;
  }
  for (const entry of entries) {
    const full = join(folder, entry.name);
    if (entry.isDirectory()) await walk(full, accept, found);
    else if (entry.isFile() && accept(entry.name)) found.push(full);
  }
}

function decodeLine(raw: Buffer): string {
  const end =
    raw.length > 0 && raw[raw.length - 1] === CARRIAGE_RETURN ? raw.length - 1 : raw.length;
  return raw.toString("utf8", 0, end);
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
