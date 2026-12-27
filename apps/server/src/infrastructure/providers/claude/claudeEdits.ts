import { isAbsolute, relative, resolve, sep } from "node:path";

import { NotFoundError } from "@chorus/core";

import type { WorkspaceFilesPort } from "@/domain/projects/projectPorts.js";
import { WorkspaceFiles } from "@/infrastructure/files/workspaceFiles.js";
import { literalLine } from "@/infrastructure/providers/agentText.js";
import { diffHeader, textChangeDiff } from "@/infrastructure/providers/textChangeDiff.js";
import { DIFF_MAX, renderDiff } from "@/infrastructure/providers/unifiedDiff.js";

import { wireObjects, wireString, type WireObject } from "./claudeWire.js";

/** The card waits this long for the file on disk; the request must not hang on a slow one. */
const READ_LIMIT_MS = 500;
const CELL_NAME_LENGTH = 40;
const NOT_FILE_LINES = "These are not the line numbers of the file";

/** What a call of a tool that changes part of a file is about to do, as far as its input says. */
export function editDiff(tool: string, input: WireObject): string | undefined {
  if (tool === "NotebookEdit") return notebookDiff(input);
  const path = wireString(input.file_path);
  if (path === undefined || (tool !== "Edit" && tool !== "MultiEdit")) return undefined;
  const edits = tool === "Edit" ? [input] : wireObjects(input.edits);
  const hunks = edits.map((edit) => editHunks(path, edit));
  if (hunks.length === 0 || hunks.includes(undefined)) return undefined;
  let diff = diffHeader(path, false);
  for (const [index, text = ""] of hunks.entries()) {
    if (index > 0 && diff.length + text.length > DIFF_MAX) {
      const rest = hunks.length - index;
      return diff + emptyHunk(`${rest} more edit${rest === 1 ? " is" : "s are"} not shown`);
    }
    diff += text;
  }
  return diff;
}

function editHunks(path: string, edit: WireObject): string | undefined {
  const { old_string: before, new_string: after } = edit;
  if (typeof before !== "string" || typeof after !== "string") return undefined;
  const remark =
    edit.replace_all === true
      ? `Every match in the file is replaced. ${NOT_FILE_LINES}`
      : NOT_FILE_LINES;
  const { diff } = textChangeDiff(path, before, after, remark);
  return diff.slice(diffHeader(path, false).length);
}

function notebookDiff(input: WireObject): string | undefined {
  const { notebook_path: path, new_source: source, edit_mode: mode } = input;
  if (typeof path !== "string" || typeof source !== "string") return undefined;
  const id = wireString(input.cell_id);
  const cell = id === undefined ? "A cell" : `Cell ${literalLine(id, CELL_NAME_LENGTH)}`;
  if (mode === "delete") return diffHeader(path, false) + emptyHunk(`${cell} is removed`);
  const remark = mode === "insert" ? "A cell is added" : `${cell} is replaced`;
  return source === ""
    ? diffHeader(path, false) + emptyHunk(`${remark}, and is empty then`)
    : textChangeDiff(path, "", source, remark).diff;
}

function emptyHunk(remark: string): string {
  return renderDiff("", [{ oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, lines: [] }], remark)
    .diff;
}

interface WriteDiffOptions {
  files?: Pick<WorkspaceFilesPort, "readFile">;
  timeLimitMs?: number;
}

/** What a Write is about to do to the file on disk. Always resolves, within the time limit. */
export async function writeDiff(
  path: string,
  content: string,
  cwd: string,
  { files = new WorkspaceFiles(), timeLimitMs = READ_LIMIT_MS }: WriteDiffOptions = {},
): Promise<string> {
  const { before, remark } = await replacedText(path, cwd, files, timeLimitMs);
  return textChangeDiff(path, before, content, remark).diff;
}

/** `before` is null for a new file and empty when the old text cannot be shown. */
async function replacedText(
  path: string,
  cwd: string,
  files: Pick<WorkspaceFilesPort, "readFile">,
  timeLimitMs: number,
): Promise<{ before: string | null; remark: string }> {
  const inside = relative(cwd, resolve(cwd, path));
  // Even a look at another place can matter: a path on another computer signs the owner in there.
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    return { before: "", remark: "Outside this project; replaces any file there now" };
  const unknown = { before: "", remark: "Replaces any file there now" };
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(done, timeLimitMs, null);
  });
  try {
    const old = await Promise.race([files.readFile(cwd, inside), late]);
    if (old === null) return unknown;
    if (old.binary) return { before: "", remark: "Replaces a binary file" };
    if (old.truncated)
      return { before: "", remark: "Replaces a file that is too large to compare" };
    return { before: old.text, remark: "Replaces the file" };
  } catch (error) {
    return error instanceof NotFoundError ? { before: null, remark: "A new file" } : unknown;
  } finally {
    clearTimeout(timer);
  }
}
