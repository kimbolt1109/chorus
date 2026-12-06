import { NotFoundError, ValidationError } from "@chorus/core";

import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

export const CHECKPOINT_REF_PREFIX = "refs/chorus/checkpoints/";

const OBJECT_ID = /^[0-9a-f]{40,64}$/;

/** The full ref a checkpoint name is stored under; rejects names git would not accept in a ref. */
export async function checkpointRef(git: ToolRunner, cwd: string, name: string): Promise<string> {
  const ref = `${CHECKPOINT_REF_PREFIX}${name}`;
  const result = await git.run(["check-ref-format", ref], { cwd, okCodes: "any" });
  if (name === "" || result.code !== 0) {
    throw new ValidationError(`"${name}" is not a valid checkpoint name`);
  }
  return ref;
}

/** Tree id of a commit, tree, branch or checkpoint (named or as a full ref). */
export async function resolveTree(git: ToolRunner, cwd: string, spec: string): Promise<string> {
  if (spec === "" || spec.startsWith("-")) {
    throw new ValidationError(`"${spec}" is not a valid revision`);
  }
  for (const candidate of candidatesFor(spec)) {
    const result = await git.run(
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `${candidate}^{tree}`],
      { cwd, okCodes: "any" },
    );
    if (result.code === 0) return result.stdout.trim();
  }
  throw new NotFoundError("Git revision", spec);
}

function candidatesFor(spec: string): string[] {
  if (spec.startsWith("refs/") || OBJECT_ID.test(spec)) return [spec];
  return [`${CHECKPOINT_REF_PREFIX}${spec}`, spec];
}
