import { stat } from "node:fs/promises";
import { normalize } from "node:path";

import type { ToolRunner } from "./gitRunner.js";

export async function isRepository(git: ToolRunner, cwd: string): Promise<boolean> {
  const info = await stat(cwd).catch(() => null);
  if (info === null || !info.isDirectory()) return false;
  const result = await git.run(["rev-parse", "--is-inside-work-tree"], { cwd, okCodes: "any" });
  return result.code === 0 && result.stdout.trim() === "true";
}

export async function repositoryRoot(git: ToolRunner, cwd: string): Promise<string> {
  const result = await git.run(["rev-parse", "--show-toplevel"], { cwd });
  return normalize(result.stdout.trim());
}

export async function headCommit(git: ToolRunner, cwd: string): Promise<string | null> {
  const result = await git.run(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
    cwd,
    okCodes: "any",
  });
  return result.code === 0 ? result.stdout.trim() : null;
}
