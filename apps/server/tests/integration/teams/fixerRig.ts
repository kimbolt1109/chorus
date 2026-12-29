import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { TeamTask, Thread } from "@chorus/core";

import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { FolderRestores } from "@/domain/threads/folderRestores.js";
import { guardTaskFolders } from "@/domain/teams/folderGuard.js";
import { TeamIntegration } from "@/domain/teams/teamIntegration.js";
import type { CheckRunResult } from "@/domain/teams/teamPorts.js";
import type { CreateTeamThreadOptions, ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aProject, aProviderEntry, aTeamRun, aTeamTask, aThread } from "@tests/support/entities.js";
import { folderSettingsFor } from "@tests/support/folderSettings.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  repoAt,
  type TempRepo,
} from "@tests/support/gitRepo.js";

export const BRANCH = "chorus/team/run-1";
export const COMMAND = "npm test";

export type FixerFolder = ReturnType<typeof repoAt> & { put: (file: string, text: string) => void };

export interface FixerScript {
  /** One turn of the fixer; what it returns is its final reply. */
  fixer: (folder: FixerFolder, attempt: number) => string | void;
  /** The check in the integration folder; by default it fails until fix.txt is there. */
  check?: (cwd: string, run: number) => Partial<CheckRunResult> & { passed: boolean };
  /** Runs on the repository before the run branches from it. */
  prepare?: (repo: TempRepo) => void;
  /** Which account's CLI loads the project .env: the fixer's, or one that comes after it. */
  envReader?: "claude-main" | "qwen-main";
  /** The wait before what a check left is put back again; by default a real timer. */
  sleep?: () => Promise<void>;
}

/** Has git itself put an ignored .env in every new worktree, as some projects do. */
export function copyEnvOnCheckout(repo: TempRepo): void {
  repo.write(".gitignore", ".env\n");
  repo.write(".git/hooks/post-checkout", "#!/bin/sh\necho A=1 > .env\n");
}

/** As `copyEnvOnCheckout`, with something else in the .env each time. */
export function newEnvOnCheckout(repo: TempRepo): void {
  repo.write(".gitignore", ".env\n");
  repo.write(".git/hooks/post-checkout", '#!/bin/sh\necho "A=$$-$(date +%s%N)" > .env\n');
}

/** The integration folder of a run whose check fails, with a scripted fixer. */
export async function fixerRig(script: FixerScript) {
  const repo = createRepo();
  script.prepare?.(repo);
  repo.write("base.txt", "base\n");
  const baseRef = repo.commit("base");
  const git = createWorkspaceForTests();
  const entries = ["claude-main", "qwen-main"].map((id) => {
    const entry = aProviderEntry(id);
    const readsProjectEnvFile = id === script.envReader;
    return { ...entry, capabilities: { ...entry.capabilities, readsProjectEnvFile } };
  });
  const providers = {
    listEntries: () => entries,
    getEntry: (id: string) => entries.find(({ profile }) => profile.id === id) ?? null,
  } as unknown as ProviderRegistryPort;
  const prompts: string[] = [];
  let thread: Thread | null = null;
  const threads = {
    createTeamThread: (options: CreateTeamThreadOptions) => (thread = aThread(options)),
    runTeamTurn: async (_threadId: string, input: { text: string }) => {
      prompts.push(input.text);
      const dir = thread!.worktree!.path;
      const put = (file: string, text: string) => writeFileSync(join(dir, file), text);
      const finalText = script.fixer({ ...repoAt(dir), put }, prompts.length) ?? "Fixed.";
      return { runId: "r", status: "completed", finalText, failure: null, tokens: null };
    },
    closeThreadSession: async () => undefined,
  } as unknown as ThreadServicePort;
  const notices: string[] = [];
  const held: string[] = [];
  let checks = 0;
  const byFile = (cwd: string) => ({ passed: existsSync(join(cwd, "fix.txt")) });
  const folderSettings = folderSettingsFor(git);
  const integration = new TeamIntegration({
    git,
    restores: new FolderRestores(git),
    folderSettings,
    threads: guardTaskFolders(threads, {
      folderSettings,
      providers,
      store: { getThread: () => thread },
    }),
    worktreesDir: createTempDir("chorus wt "),
    providers,
    checkRunner: {
      run: async (cwd, command) => {
        checks += 1;
        const result = (script.check ?? byFile)(cwd, checks);
        const tail = result.passed ? "ok" : "fix.txt missing";
        return { command, exitCode: result.passed ? 0 : 1, tail, ...result };
      },
    },
    sleep: script.sleep,
    onHeld: (_runId, reason) => held.push(reason),
    onNotice: (_runId, text) => notices.push(text),
  });
  const { options } = aTeamRun();
  const [model] = options.routing.hard;
  const hard = [model!, { ...model!, profileId: "qwen-main" }];
  const run = aTeamRun({
    id: "run-1",
    baseRef,
    baseBranch: "main",
    integrationBranch: BRANCH,
    options: { ...options, routing: { ...options.routing, hard } },
  });
  const project = aProject({ path: repo.dir, defaultMode: "full", checkCommand: COMMAND });
  const folder = await integration.ensureIntegrationWorktree(run, repo.dir);
  /** Merges a task whose branch adds one file, the check included; returns it as merged. */
  const merge = async (id: string, summary = `SUMMARY-${id}`): Promise<TeamTask> => {
    const file = `${id}.txt`;
    repo.git("checkout", "--quiet", "-b", `task/${id}`, baseRef);
    repo.write(file, `${id}\n`);
    repo.commit(`task ${id}`);
    repo.git("checkout", "--quiet", "main");
    const planned = { ...aTeamTask().planned, id, title: `Title of ${id}` };
    const result = { summary, filesChanged: [file], checks: [], openQuestions: [] };
    const task = aTeamTask({ runId: run.id, id, planned, branch: `task/${id}`, result });
    const checks = { compareWithBase: async () => null };
    const { signal } = new AbortController();
    const outcome = await integration.mergeAndCheck(run, project, task, checks, signal);
    if (!outcome.ok) throw new Error(outcome.reason);
    return { ...task, status: "merged" };
  };
  return {
    merge,
    repo,
    git,
    run,
    project,
    integration,
    notices,
    held,
    prompts,
    folder: repoAt(folder),
    checksRun: () => checks,
    before: repo.git("rev-parse", BRANCH),
    tip: () => repo.git("rev-parse", BRANCH),
    onBranch: () => repo.git("ls-tree", "-r", "--name-only", BRANCH).split("\n"),
    repair: (tasks: readonly TeamTask[] = []) =>
      integration.runIntegrationChecks(run, project, tasks),
  };
}
