import type { ChangedFiles } from "./changedFiles.js";
import type { TaskResult } from "./teamPlan.js";

/** Names of files a task changed: some of them, and how many there are. */
export interface FileNames {
  paths: readonly string[];
  total: number;
}

export interface MergedTask {
  id: string;
  title: string;
  files: FileNames;
}

/** Files named for a task the reader builds on. */
export const DEPENDENCY_FILES = 15;
/** Files named for any other task. */
const OTHER_FILES = 3;

/** What git saw a task change; what its worker reports when git was not asked. */
export function filesOfTask(task: {
  changed?: ChangedFiles;
  result: Pick<TaskResult, "filesChanged"> | null;
}): FileNames {
  const { changed, result } = task;
  if (changed !== undefined) {
    return { paths: changed.files.map(({ path }) => path), total: changed.total };
  }
  const paths = result?.filesChanged ?? [];
  return { paths, total: paths.length };
}

/** "a.ts, b.ts and 3 more", on one line; empty when there are none. */
export function nameFiles({ paths, total }: FileNames, most: number): string {
  const named = paths.slice(0, most).map((path) => path.replace(/\s+/g, " "));
  if (named.length === 0) return "";
  const rest = total - named.length;
  return `${named.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`;
}

/**
 * One line per task, oldest first as given, in at most `maxChars` characters. The newest name some
 * of their files; when there is no room for that the older ones are shortened to id and title, and
 * past that the oldest are only counted.
 */
export function renderMergedTasks(tasks: readonly MergedTask[], maxChars: number): string {
  const short = tasks.map(({ id, title }) => `- ${id} (${title})`);
  const size = (lines: readonly string[]) => lines.join("\n").length;
  let dropped = 0;
  const counted = () => (dropped === 0 ? [] : [`- and ${dropped} earlier ones`]);
  while (dropped < short.length && size([...counted(), ...short.slice(dropped)]) > maxChars) {
    dropped += 1;
  }
  const lines = short.slice(dropped);
  let left = maxChars - size([...counted(), ...lines]);
  for (let at = tasks.length - 1; at >= dropped; at -= 1) {
    const files = nameFiles(tasks[at]!.files, OTHER_FILES);
    const extra = files === "" ? "" : `: ${files}`;
    if (extra.length > left) break;
    lines[at - dropped] += extra;
    left -= extra.length;
  }
  return [...counted(), ...lines].join("\n");
}
