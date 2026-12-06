import type { GitStatus } from "@chorus/core";

export type StatusFile = GitStatus["files"][number];

export interface ParsedStatus {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: StatusFile[];
}

/** Fields before the path in each `git status --porcelain=v2` entry type. */
const LEADING_FIELDS: Record<string, number> = { "1": 8, "2": 9, u: 10 };
const UNCHANGED = ".";

/** Parses `git status --porcelain=v2 --branch -z`. Renames and copies carry the old path as a second record. */
export function parseStatus(output: string): ParsedStatus {
  const parsed: ParsedStatus = { branch: null, upstream: null, ahead: 0, behind: 0, files: [] };
  const records = output.split("\0");
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? "";
    if (record.startsWith("# ")) {
      readHeader(record, parsed);
    } else if (record.startsWith("? ")) {
      parsed.files.push({ path: record.slice(2), status: "untracked", staged: false });
    } else if (record.startsWith("2 ")) {
      index += 1;
      pushEntry(record, parsed.files);
    } else if (record.startsWith("1 ") || record.startsWith("u ")) {
      pushEntry(record, parsed.files);
    }
  }
  return parsed;
}

function readHeader(record: string, parsed: ParsedStatus): void {
  const space = record.indexOf(" ", 2);
  const key = record.slice(2, space);
  const value = record.slice(space + 1);
  if (key === "branch.head") {
    parsed.branch = value === "(detached)" ? null : value;
  } else if (key === "branch.upstream") {
    parsed.upstream = value;
  } else if (key === "branch.ab") {
    const match = /^\+(\d+) -(\d+)$/.exec(value);
    parsed.ahead = Number(match?.[1] ?? 0);
    parsed.behind = Number(match?.[2] ?? 0);
  }
}

function pushEntry(record: string, files: StatusFile[]): void {
  const type = record.slice(0, 1);
  const leading = LEADING_FIELDS[type] ?? 0;
  const fields: string[] = [];
  let offset = 0;
  for (let count = 0; count < leading; count += 1) {
    const space = record.indexOf(" ", offset);
    if (space < 0) return;
    fields.push(record.slice(offset, space));
    offset = space + 1;
  }
  const path = record.slice(offset);
  const xy = fields[1] ?? "..";
  if (type === "u") {
    files.push({ path, status: "conflicted", staged: false });
    return;
  }
  const indexState = xy.slice(0, 1);
  const worktreeState = xy.slice(1, 2);
  files.push({
    path,
    status: type === "2" ? "renamed" : statusOf(indexState, worktreeState),
    staged: indexState !== UNCHANGED,
  });
}

/** Net change against HEAD: an added file stays added however it was edited afterwards. */
function statusOf(indexState: string, worktreeState: string): StatusFile["status"] {
  if (indexState === "A" || worktreeState === "A") return "added";
  if (indexState === "D" || worktreeState === "D") return "deleted";
  return "modified";
}
