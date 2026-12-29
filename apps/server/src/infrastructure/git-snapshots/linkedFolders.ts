import { join } from "node:path";

import { z } from "zod";

import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

import { isLink } from "./folderLinks.js";
import { CHECKPOINT_REF_PREFIX } from "./gitRefs.js";

const LINE = /^Linked-Folders: (.*)$/m;
const FoldersSchema = z.array(z.string());

/**
 * The folders of `tree`, a snapshot of the working tree at `root`, that are links there. Only Windows
 * has links that git takes for folders; elsewhere the tree itself says what is one.
 */
export async function linkedFoldersIn(
  git: ToolRunner,
  root: string,
  tree: string,
): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const { stdout } = await git.run(["ls-tree", "-r", "-d", "-z", "--name-only", tree], {
    cwd: root,
  });
  const folders = stdout.split("\0").filter((folder) => folder !== "");
  const areLinks = await Promise.all(folders.map((folder) => isLink(join(root, folder))));
  return folders.filter((_, index) => areLinks[index]);
}

/** The last line of a checkpoint's message. */
export function linkedFoldersLine(folders: readonly string[]): string {
  return `Linked-Folders: ${JSON.stringify(folders)}`;
}

/** The folders of a checkpoint that were links; null for one of an earlier Uriel, which does not say. */
export async function linkedFoldersOf(
  git: ToolRunner,
  cwd: string,
  name: string,
): Promise<string[] | null> {
  // Unlike `git show`, this prints a name as it was stored, whatever encoding git logs in.
  const { stdout } = await git.run(["cat-file", "commit", `${CHECKPOINT_REF_PREFIX}${name}`], {
    cwd,
  });
  const line = LINE.exec(stdout)?.[1];
  return line === undefined ? null : FoldersSchema.parse(JSON.parse(line));
}
