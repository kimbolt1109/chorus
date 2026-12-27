import { z } from "zod";

const count = z.number().int().nonnegative();

/** How many files of a change are named one by one; the rest are counted. */
export const MAX_LISTED_FILES = 40;

/** Past this many lines a diff no longer fits what most agents see of one command's output. */
const LONG_CHANGE_LINES = 600;

export const ChangedFileSchema = z.object({
  path: z.string(),
  /** Where the file was before; set for a rename. */
  oldPath: z.string().optional(),
  added: count,
  removed: count,
  binary: z.boolean().optional(),
});
export type ChangedFile = z.infer<typeof ChangedFileSchema>;

/** The files of a change as git counts them, whatever an agent reports. */
export const ChangedFilesSchema = z.object({
  /** At most MAX_LISTED_FILES of them, in git's order. */
  files: z.array(ChangedFileSchema),
  total: count,
  /** Lines over all files, the unlisted ones included. */
  added: count,
  removed: count,
});
export type ChangedFiles = z.infer<typeof ChangedFilesSchema>;

export function listChangedFiles(all: readonly ChangedFile[]): ChangedFiles {
  const sum = (key: "added" | "removed") => all.reduce((lines, file) => lines + file[key], 0);
  return {
    files: all.slice(0, MAX_LISTED_FILES),
    total: all.length,
    added: sum("added"),
    removed: sum("removed"),
  };
}

export function isLongChange({ added, removed }: ChangedFiles): boolean {
  return added + removed > LONG_CHANGE_LINES;
}

/** "2 files, +3 -0" */
export function sizeOfChange({ total, added, removed }: ChangedFiles): string {
  return `${total} ${total === 1 ? "file" : "files"}, +${added} -${removed}`;
}

/** One line per file, and one for the number of those not listed. */
export function renderChangedFiles({ files, total }: ChangedFiles): string {
  const lines = files.map((file) => {
    const size = file.binary === true ? "(binary)" : `+${file.added} -${file.removed}`;
    const from = file.oldPath === undefined ? "" : ` (was ${onOneLine(file.oldPath)})`;
    return `- ${onOneLine(file.path)}${from} ${size}`;
  });
  const rest = total - files.length;
  if (rest > 0) lines.push(`- and ${rest} more`);
  return lines.join("\n");
}

function onOneLine(path: string): string {
  return path.replace(/\s+/g, " ");
}
