import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** Makes a worktree look as when git was killed while it wrote the files; `missing` never came. */
export function leaveHalfMade(folder: string, missing: string): void {
  const link = readFileSync(join(folder, ".git"), "utf8");
  const record = resolve(folder, link.replace(/^gitdir:/, "").trim());
  writeFileSync(join(record, "locked"), "initializing\n");
  renameSync(join(record, "index"), join(record, "index.lock"));
  rmSync(join(folder, missing));
}
