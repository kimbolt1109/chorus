import { evenShare, type Diff, type DiffFile } from "@chorus/core";

/** Room for the names of the files that are not shown. */
const NAMES_BYTES = 1_000;
/** A patch cut shorter than this tells a reader next to nothing. */
const LEAST_SHARE_BYTES = 1_500;

const GENERATED_NAMES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "cargo.lock",
  "go.sum",
  "uv.lock",
  "poetry.lock",
]);
const GENERATED_ENDINGS = [".snap", ".min.js", ".map", ".svg"];

/**
 * The patches of a change in at most `budget` bytes. When they do not all fit, every file is cut to
 * the same length and shorter ones stay whole, so that a few large files cannot hide the others. A
 * change too wide even for that shows its smallest files. What is not shown is named with its size;
 * so are lock files and other generated ones, unless there is nothing else to read.
 */
export function shareOutDiff(diff: Diff, budget: number): string {
  const readable = diff.files.filter((file) => !file.binary && file.patch !== "");
  const written = readable.filter((file) => !isGenerated(file.path));
  const candidates = written.length > 0 ? written : readable;
  const pieces =
    cutEvenly(candidates, budget - bytes(nameHidden(diff.files, new Set(candidates)))) ??
    smallestFirst(candidates, budget - NAMES_BYTES);
  const shown = diff.files.map((file) => pieces.get(file) ?? "").join("");
  return `${shown}${nameHidden(diff.files, new Set(pieces.keys()))}`;
}

type Pieces = Map<DiffFile, string>;

/** Every file, cut to one length where that is needed; null when that length would be too short. */
function cutEvenly(files: readonly DiffFile[], room: number): Pieces | null {
  const sizes = files.map(({ patch }) => bytes(patch));
  let share = Infinity;
  // Each line that says a file is cut takes room too, and with less room more files are cut.
  for (let counted = -1; ;) {
    const cut = files.filter((file, at) => file.truncated || sizes[at]! > share);
    if (cut.length === counted) break;
    counted = cut.length;
    const lines = cut.reduce((sum, file) => sum + bytes(cutLine(file)), 0);
    share = evenShare(sizes, room - lines);
  }
  if (share < LEAST_SHARE_BYTES) return null;
  return new Map(files.map((file) => [file, piece(file, share)]));
}

/** As many files as fit, the smallest first, none longer than the least that is worth reading. */
function smallestFirst(files: readonly DiffFile[], room: number): Pieces {
  const pieces: Pieces = new Map();
  let left = room;
  const ascending = [...files].sort((a, b) => bytes(a.patch) - bytes(b.patch));
  for (const file of ascending) {
    const text = piece(file, LEAST_SHARE_BYTES);
    left -= bytes(text);
    if (left < 0) break;
    pieces.set(file, text);
  }
  return pieces;
}

function piece(file: DiffFile, most: number): string {
  const { patch, truncated } = file;
  if (bytes(patch) <= most) return truncated ? `${patch}${cutLine(file)}` : patch;
  // A character cut in half is in the last line, which goes.
  const head = Buffer.from(patch).subarray(0, most).toString("utf8");
  return `${head.slice(0, head.lastIndexOf("\n") + 1)}${cutLine(file)}`;
}

function cutLine({ path }: DiffFile): string {
  return `(${path} is cut here: over the size limit)\n`;
}

/** One line naming the files that are not in `shown`, as many as fit, in git's order. */
function nameHidden(files: readonly DiffFile[], shown: ReadonlySet<DiffFile>): string {
  const hidden = files.filter((file) => !shown.has(file));
  if (hidden.length === 0) return "";
  const lead = `(${hidden.length} ${hidden.length === 1 ? "file" : "files"} not shown: `;
  const names: string[] = [];
  let left = NAMES_BYTES - bytes(`${lead} and ${hidden.length} more)\n`);
  for (const { path, binary, additions, deletions } of hidden) {
    const name = `${path} ${binary ? "binary" : `+${additions} -${deletions}`}`;
    left -= bytes(name) + 2;
    if (left < 0) break;
    names.push(name);
  }
  const rest = hidden.length - names.length;
  return `${lead}${names.join(", ")}${rest > 0 ? ` and ${rest} more` : ""})\n`;
}

function isGenerated(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return GENERATED_NAMES.has(name) || GENERATED_ENDINGS.some((ending) => name.endsWith(ending));
}

function bytes(text: string): number {
  return Buffer.byteLength(text);
}
