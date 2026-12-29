import { normalize } from "node:path";

import type { WorktreeInfo } from "@/domain/git/workspaceGit.js";

const BRANCH_PREFIX = "refs/heads/";
/** Git locks a new worktree with this reason until its files are there. */
const HALF_MADE = "locked initializing";

/** Parses `git worktree list --porcelain -z`: NUL-ended `key value` fields, an extra NUL between worktrees. */
export function parseWorktreeList(output: string): WorktreeInfo[] {
  const worktrees: WorktreeInfo[] = [];
  let current: WorktreeInfo | null = null;
  for (const field of output.split("\0")) {
    if (field === "") {
      current = null;
    } else if (field.startsWith("worktree ")) {
      current = { path: normalize(field.slice("worktree ".length)), branch: null, head: "" };
      worktrees.push(current);
    } else if (current !== null && field.startsWith("HEAD ")) {
      current.head = field.slice("HEAD ".length);
    } else if (current !== null && field === HALF_MADE) {
      current.halfMade = true;
    } else if (current !== null && (field === "locked" || field.startsWith("locked "))) {
      current.locked = true;
    } else if (current !== null && (field === "prunable" || field.startsWith("prunable "))) {
      current.missing = true;
    } else if (current !== null && field.startsWith("branch ")) {
      const ref = field.slice("branch ".length);
      current.branch = ref.startsWith(BRANCH_PREFIX) ? ref.slice(BRANCH_PREFIX.length) : ref;
    }
  }
  return worktrees;
}
