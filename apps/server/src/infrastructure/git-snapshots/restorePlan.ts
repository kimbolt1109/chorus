/** How git marks an entry that only names a commit of another repository. */
const GITLINK_MODE = "160000";
const IGNORE_FILE = ".gitignore";

export interface RestorePlan {
  /** Files the checkpoint has that the working tree lacks or holds in another version. */
  write: string[];
  /** Those of `write` that the working tree lacks, or hides because they are ignored by now. */
  lacking: string[];
  /** Files the working tree has that the checkpoint lacks. */
  delete: string[];
  /** Paths whose type changed (file, symlink); the old entry must go before the checkpoint's is written. */
  retype: string[];
  /** A .gitignore differs, so the working tree's ignore rules are not the checkpoint's. */
  ignoreRulesDiffer: boolean;
}

/**
 * Reads `git diff-tree -r -z --raw --no-renames <current> <checkpoint>` into what restoring needs.
 * Gitlinks (submodules, nested repositories) are skipped: a restore never deletes a repository and
 * cannot move another repository's HEAD.
 */
export function planRestore(output: string): RestorePlan {
  const plan: RestorePlan = {
    write: [],
    lacking: [],
    delete: [],
    retype: [],
    ignoreRulesDiffer: false,
  };
  const tokens = output.split("\0");
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const [oldMode, newMode, , , status] = (tokens[index] ?? "").slice(1).split(" ");
    const path = tokens[index + 1] ?? "";
    if (path === IGNORE_FILE || path.endsWith(`/${IGNORE_FILE}`)) plan.ignoreRulesDiffer = true;
    if (oldMode === GITLINK_MODE || newMode === GITLINK_MODE) continue;
    if (status === "D") plan.delete.push(path);
    else if (status === "T") plan.retype.push(path);
    else plan.write.push(path);
    if (status === "A") plan.lacking.push(path);
    if (status === "T") plan.write.push(path);
  }
  return plan;
}

/** The files in the output of `git ls-files --stage -z` or `git ls-tree -r -z`, without gitlinks. */
export function filesListed(output: string): string[] {
  return output
    .split("\0")
    .filter((entry) => entry !== "" && !entry.startsWith(GITLINK_MODE))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));
}

/**
 * Splits `paths` into those that must be removed before the `write` files are put down (a file
 * where a folder is due, a folder's content where a file is due, a name the write puts down under
 * other casing) and those that can go afterwards. Paths are compared without regard to case: on a
 * case-insensitive file system (Windows, macOS) `NOTES.md` and `notes.md` are one file, so removing
 * the old name after the write would delete the checkpoint's file.
 */
export function orderRemovals(
  paths: readonly string[],
  write: readonly string[],
): { beforeWrite: string[]; afterWrite: string[] } {
  const files = new Set(write.map(foldCase));
  const folders = new Set(write.flatMap(ancestorsOf).map(foldCase));
  const beforeWrite: string[] = [];
  const afterWrite: string[] = [];
  for (const path of paths) {
    const name = foldCase(path);
    const blocks =
      files.has(name) ||
      folders.has(name) ||
      ancestorsOf(path).some((dir) => files.has(foldCase(dir)));
    (blocks ? beforeWrite : afterWrite).push(path);
  }
  return { beforeWrite, afterWrite };
}

/** Windows and macOS open a file under its name in any case. */
export function foldCase(path: string): string {
  return path.toLowerCase();
}

/** The folders that lead to `path`, the innermost first. */
export function ancestorsOf(path: string): string[] {
  const ancestors: string[] = [];
  for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/", slash - 1)) {
    ancestors.push(path.slice(0, slash));
  }
  return ancestors;
}
