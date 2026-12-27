import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

import { CHECKPOINT_REF_PREFIX } from "./gitRefs.js";

/** Git dates a commit to the second, too coarse to tell what a command did right afterwards. */
const TAKEN_AT = /^Taken-At: (\d+)$/m;

/** The last lines of a checkpoint's message. `atMs` is a time after its files were read. */
export function takenAtLine(atMs: number): string {
  return `Taken-At: ${atMs}`;
}

/** Whatever was made after this was not there when the files of the checkpoint were read. */
export async function checkpointTakenAt(
  git: ToolRunner,
  cwd: string,
  name: string,
): Promise<number> {
  const { stdout } = await git.run(
    ["show", "--no-patch", "--format=%ct%n%b", `${CHECKPOINT_REF_PREFIX}${name}`, "--"],
    { cwd },
  );
  const exact = TAKEN_AT.exec(stdout)?.[1];
  return exact === undefined ? (Number.parseInt(stdout, 10) + 1) * 1000 : Number(exact);
}
