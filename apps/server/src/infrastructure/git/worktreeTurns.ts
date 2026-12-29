import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

import { ProjectQueue } from "@/domain/teams/projectQueue.js";

import type { RunOptions, RunResult, ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

const RECORD_POLL_MS = 10;
const READ_TRIES = 3;

/**
 * git for the commands that read or change the worktrees of a repository.
 *
 * Each of them reads the record of every worktree, and git writes and deletes a record file by file:
 * whoever meets a `commondir` that is still empty ends with "failed to read .../commondir". So the
 * commands that change something run one at a time for each repository, whichever run or chat wants
 * them, and those that only read are tried again. An `add` holds up the others only until its record
 * is whole, not while git fills the folder, which takes much longer.
 */
export function withWorktreeTurns(git: ToolRunner): ToolRunner {
  const queue = new ProjectQueue();
  const repositories = new Map<string, Promise<string>>();

  const repositoryOf = (cwd: string): Promise<string> => {
    const known = repositories.get(cwd);
    if (known !== undefined) return known;
    const found = git
      .run(["rev-parse", "--git-common-dir"], { cwd })
      .then(({ stdout }) => resolve(cwd, stdout.trim()));
    repositories.set(cwd, found);
    found.catch(() => repositories.delete(cwd));
    return found;
  };

  const inTurn = async (args: readonly string[], options: RunOptions): Promise<RunResult> => {
    const repository = await repositoryOf(options.cwd);
    const { command } = await queue.run(repository, async () => {
      const command = git.run(args, options);
      const isOver = command.then(
        () => true,
        () => true,
      );
      await (args[1] === "add" ? untilRecorded(folderOf(args), isOver) : isOver);
      return { command };
    });
    return command;
  };

  const run: ToolRunner["run"] = (args, options) => {
    const [command, action] = args;
    if (command === "for-each-ref" || (command === "worktree" && action === "list")) {
      return readAgain(() => git.run(args, options));
    }
    return command === "worktree" || command === "branch"
      ? inTurn(args, options)
      : git.run(args, options);
  };
  return { ...git, run };
}

function folderOf(args: readonly string[]): string {
  return args[args.indexOf("--") + 1] ?? "";
}

async function untilRecorded(folder: string, isOver: Promise<boolean>): Promise<void> {
  for (;;) {
    const over = await Promise.race([isOver, setTimeout(RECORD_POLL_MS, false)]);
    if (over || (await isRecorded(folder))) return;
  }
}

/** Whether `folder` is a worktree about which git has written all that others read. */
export async function isRecorded(folder: string): Promise<boolean> {
  try {
    const link = await readFile(join(folder, ".git"), "utf8");
    const record = resolve(folder, link.replace(/^gitdir:/, "").trim());
    return (await readFile(join(record, "commondir"), "utf8")).trim() !== "";
  } catch {
    return false;
  }
}

async function readAgain(read: () => Promise<RunResult>): Promise<RunResult> {
  for (let left = READ_TRIES - 1; left > 0; left -= 1) {
    try {
      return await read();
    } catch {
      await setTimeout(RECORD_POLL_MS);
    }
  }
  return read();
}
