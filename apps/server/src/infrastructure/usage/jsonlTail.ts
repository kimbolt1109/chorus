import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import type { UsageFileCursor } from "@/domain/usage/externalUsage.js";

const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;
/** Files are read in blocks of this size; only a longer line needs more. */
const BLOCK_BYTES = 1024 * 1024;

/** The bytes of a file that a pass still has to read. */
export interface UnreadPart {
  start: number;
  /** The file's size when the pass looked; what is appended later belongs to the next pass. */
  size: number;
  mtimeMs: number;
  /** True when the file was replaced since the cursor saw it, so that it is read from the start. */
  restarted: boolean;
}

/**
 * Looks at a line's raw bytes to say whether it is wanted. A rejected line is never decoded, which
 * is what keeps memory flat on transcripts of a gigabyte and more. The bytes are only valid during
 * the call: the next block overwrites them.
 */
export type LineFilter = (raw: Buffer) => boolean;

/** Takes one line and the byte offset of its first byte in the file. */
export type LineHandler = (text: string, offset: number) => void;

/**
 * What was appended since `previous`. A file that is shorter than it was, or older than the one the
 * cursor saw, was replaced: all of it is unread.
 */
export async function findUnread(
  path: string,
  previous: UsageFileCursor | null,
): Promise<UnreadPart> {
  const { size, mtimeMs } = await stat(path);
  if (previous === null || previous.path !== path) {
    return { start: 0, size, mtimeMs, restarted: false };
  }
  const restarted = size < previous.offset || size < previous.size || mtimeMs < previous.mtimeMs;
  return { start: restarted ? 0 : previous.offset, size, mtimeMs, restarted };
}

/**
 * Hands over the complete lines of `part` one by one, so a caller keeps only what it makes of them,
 * and returns the offset just after the last one. A last line without its newline is still being
 * written: the offset stays before it and the next pass reads it whole. Blank lines and lines
 * `accept` rejects are dropped but still move the offset. A part with nothing in it costs no open.
 */
export async function readLines(
  path: string,
  part: UnreadPart,
  accept: LineFilter,
  onLine: LineHandler,
): Promise<number> {
  let lineStart = part.start;
  if (part.start >= part.size) return lineStart;

  const file = await open(path);
  let buffer = takeBuffer();
  try {
    let position = part.start;
    /** Bytes at the front of the buffer that belong to a line whose end was not read yet. */
    let held = 0;
    while (position < part.size) {
      if (held === buffer.length) buffer = doubled(buffer);
      const wanted = Math.min(buffer.length - held, part.size - position);
      const { bytesRead } = await file.read(buffer, held, wanted, position);
      if (bytesRead === 0) break;
      position += bytesRead;

      const filled = buffer.subarray(0, held + bytesRead);
      let from = 0;
      let newline = filled.indexOf(NEWLINE, held);
      while (newline !== -1) {
        const raw = filled.subarray(from, newline);
        const text = accept(raw) ? decodeLine(raw) : "";
        if (text !== "") onLine(text, lineStart);
        lineStart += raw.length + 1;
        from = newline + 1;
        newline = filled.indexOf(NEWLINE, from);
      }
      buffer.copyWithin(0, from, filled.length);
      held = filled.length - from;
    }
    return lineStart;
  } finally {
    returnBuffer(buffer);
    await file.close();
  }
}

/**
 * One buffer serves file after file, because a new one for each is what made a first scan's memory
 * climb. A read that finds it taken allocates its own.
 */
let spareBuffer: Buffer | null = null;

function takeBuffer(): Buffer {
  const buffer = spareBuffer ?? Buffer.allocUnsafeSlow(BLOCK_BYTES);
  spareBuffer = null;
  return buffer;
}

/** A buffer that grew for one long line is let go, so that the line does not hold memory for good. */
function returnBuffer(buffer: Buffer): void {
  if (buffer.length === BLOCK_BYTES) spareBuffer = buffer;
}

function doubled(buffer: Buffer): Buffer {
  const larger = Buffer.allocUnsafeSlow(buffer.length * 2);
  buffer.copy(larger);
  return larger;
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
