import {
  ConflictError,
  NotFoundError,
  type Diff,
  type GitStatus,
  type RpcParams,
  type RpcResult,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { StoreReader } from "@/domain/persistence/store.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";

import { listAllRunsAscending } from "./threadRecovery.js";

export interface ThreadGitActionsDeps {
  store: StoreReader;
  projects: ProjectServicePort;
  git: WorkspaceGit;
}

/** Git status, diff, commit, push, PR, and branch operations scoped to a project or thread. */
export class ThreadGitActions {
  private readonly store: StoreReader;
  private readonly projects: ProjectServicePort;
  private readonly git: WorkspaceGit;

  constructor(deps: ThreadGitActionsDeps) {
    this.store = deps.store;
    this.projects = deps.projects;
    this.git = deps.git;
  }

  async gitStatus(params: RpcParams<"git.status">): Promise<GitStatus> {
    const cwd = this.projects.resolveCwd(params.projectId, params.threadId);
    return this.git.status(cwd);
  }

  async gitDiff(params: RpcParams<"git.diff">): Promise<Diff> {
    const thread = this.store.getThread(params.threadId);
    if (thread === null) throw new NotFoundError("Thread", params.threadId);

    const cwd = this.projects.resolveCwd(thread.projectId, thread.id);
    if (!(await this.git.isRepository(cwd))) {
      return { baseRef: null, files: [] };
    }

    const runs = listAllRunsAscending(this.store, thread.id);

    if (params.scope === "run") {
      const index =
        params.runId !== undefined
          ? runs.findIndex((run) => run.id === params.runId)
          : runs.length - 1;
      if (index === -1) {
        if (params.runId !== undefined) throw new NotFoundError("Run", params.runId);
        return { baseRef: null, files: [] };
      }
      const targetRun = runs[index];
      if (targetRun === undefined || targetRun.checkpointRef === null) {
        return { baseRef: null, files: [] };
      }
      const nextCheckpoint = runs.slice(index + 1).find((run) => run.checkpointRef !== null);
      const to = nextCheckpoint?.checkpointRef ?? "worktree";
      return this.git.diff(cwd, targetRun.checkpointRef, to);
    }

    let from: string | null = thread.worktree?.baseRef ?? null;
    if (from === null) {
      from = runs.find((run) => run.checkpointRef !== null)?.checkpointRef ?? null;
    }
    if (from === null) {
      from = await this.git.headCommit(cwd);
    }
    if (from === null) {
      return { baseRef: null, files: [] };
    }
    return this.git.diff(cwd, from, "worktree");
  }

  async gitCommit(params: RpcParams<"git.commit">): Promise<RpcResult<"git.commit">> {
    const cwd = this.projects.resolveCwd(params.projectId, params.threadId);
    const supplied = params.message?.trim() ?? "";
    let message = supplied;
    if (message === "") {
      const status = await this.git.status(cwd);
      if (!status.isRepo) {
        throw new ConflictError("Workspace is not a git repository");
      }
      const thread = params.threadId !== undefined ? this.store.getThread(params.threadId) : null;
      message = buildFallbackCommitMessage(thread?.title ?? null, status.files);
    }
    const commit = await this.git.commitAll(cwd, message);
    return { commit, message };
  }

  async gitPush(params: RpcParams<"git.push">): Promise<{ ok: true }> {
    const cwd = this.projects.resolveCwd(params.projectId, params.threadId);
    await this.git.push(cwd);
    return { ok: true };
  }

  async gitOpenPullRequest(
    params: RpcParams<"git.openPullRequest">,
  ): Promise<RpcResult<"git.openPullRequest">> {
    const cwd = this.projects.resolveCwd(params.projectId, params.threadId);
    const thread = params.threadId !== undefined ? this.store.getThread(params.threadId) : null;
    const suppliedTitle = params.title?.trim() ?? "";
    let title = suppliedTitle || thread?.title.trim() || "";
    if (title === "") {
      const status = await this.git.status(cwd);
      title = status.branch ?? "Chorus changes";
    }
    return this.git.openPullRequest(cwd, {
      title,
      body: params.body ?? "",
      draft: params.draft,
    });
  }

  async gitBranches(params: RpcParams<"git.branches">): Promise<RpcResult<"git.branches">> {
    const cwd = this.projects.resolveCwd(params.projectId);
    return this.git.branches(cwd);
  }
}

function buildFallbackCommitMessage(
  threadTitle: string | null,
  files: readonly { path: string; status: string }[],
): string {
  const title = threadTitle?.trim() ?? "";
  const summary = summarizeChangedFiles(files);
  if (title !== "" && summary !== "") {
    return `${title}\n\nChanged files: ${summary}`;
  }
  if (title !== "") return title;
  if (summary !== "") return `Update ${summary}`;
  return "Update workspace";
}

function summarizeChangedFiles(files: readonly { path: string }[]): string {
  if (files.length === 0) return "";
  const shown = files.slice(0, 3).map((file) => file.path);
  if (files.length <= 3) return shown.join(", ");
  return `${shown.join(", ")} and ${files.length - 3} more`;
}
