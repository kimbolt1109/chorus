import {
  ConflictError,
  NotFoundError,
  ValidationError,
  type Diff,
  type GitStatus,
  type RpcParams,
  type RpcResult,
  type Thread,
} from "@chorus/core";

import type { DiffOptions, WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { StoreReader } from "@/domain/persistence/store.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";

import { listAllRunsAscending } from "./threadRecovery.js";

/** The empty tree git uses as the parent of a root commit. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const COMMIT_SHA = /^[0-9a-f]{4,64}$/i;

export interface ThreadGitActionsDeps {
  store: StoreReader;
  projects: Pick<ProjectServicePort, "resolveCwd">;
  git: WorkspaceGit;
}

/** Git status, diff, commit, push, PR, and branch operations scoped to a project or thread. */
export class ThreadGitActions {
  private readonly store: StoreReader;
  private readonly projects: ThreadGitActionsDeps["projects"];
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

    const folder = this.projects.resolveCwd(thread.projectId, thread.id);
    const isThere = await this.git.isRepository(folder);
    if (!isThere && (thread.worktree === null || params.scope === "uncommitted")) {
      return { baseRef: null, files: [] };
    }

    const cwd = isThere ? folder : this.projects.resolveCwd(thread.projectId);
    const options: DiffOptions = params.hideWhitespace === true ? { hideWhitespace: true } : {};
    if (params.scope === "commit") return this.diffCommit(cwd, commitShaOf(params), options);
    const now = isThere ? "worktree" : await this.lastCommitOf(thread, cwd);
    const runs = listAllRunsAscending(this.store, thread.id);

    switch (params.scope) {
      case "uncommitted": {
        const head = (await this.git.headCommit(cwd)) ?? EMPTY_TREE;
        return this.git.diff(cwd, head, now, options);
      }
      case "changes": {
        const base =
          thread.worktree?.baseRef ??
          (await this.git.baseBranchRef(cwd)) ??
          (await this.git.headCommit(cwd));
        if (base === null || base === "") return { baseRef: null, files: [] };
        return this.git.diff(cwd, base, now, options);
      }
      case "run": {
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
          if (isThere) return { baseRef: null, files: [] };
          throw new ConflictError("Uriel has no copy of the files from before this turn any more.");
        }
        const nextCheckpoint = runs.slice(index + 1).find((run) => run.checkpointRef !== null);
        const to = nextCheckpoint?.checkpointRef ?? now;
        return this.git.diff(cwd, targetRun.checkpointRef, to, options);
      }
      case "thread": {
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
        return this.git.diff(cwd, from, now, options);
      }
    }
  }

  async gitCommits(params: RpcParams<"git.commits">): Promise<RpcResult<"git.commits">> {
    const cwd = this.projects.resolveCwd(params.projectId, params.threadId);
    return this.git.listCommits(cwd, params.limit ?? 100);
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
      title = status.branch ?? "Uriel changes";
    }
    return this.git.openPullRequest(cwd, {
      title,
      body: params.body ?? "",
      draft: params.draft,
    });
  }

  async gitListPullRequests(
    params: RpcParams<"git.listPullRequests">,
  ): Promise<RpcResult<"git.listPullRequests">> {
    const cwd = this.projects.resolveCwd(params.projectId, params.threadId);
    return this.git.listPullRequests(cwd, params.state ?? "open");
  }

  async gitGetPullRequest(
    params: RpcParams<"git.getPullRequest">,
  ): Promise<RpcResult<"git.getPullRequest">> {
    const cwd = this.projects.resolveCwd(params.projectId, params.threadId);
    return this.git.getPullRequest(cwd, params.number);
  }

  async gitCommentPullRequest(params: RpcParams<"git.commentPullRequest">): Promise<{ ok: true }> {
    const cwd = this.projects.resolveCwd(params.projectId, params.threadId);
    return this.git.commentPullRequest(cwd, params.number, params.body);
  }

  async gitMergePullRequest(params: RpcParams<"git.mergePullRequest">): Promise<{ ok: true }> {
    const cwd = this.projects.resolveCwd(params.projectId, params.threadId);
    return this.git.mergePullRequest(cwd, params.number, params.method ?? "squash");
  }

  async gitBranches(params: RpcParams<"git.branches">): Promise<RpcResult<"git.branches">> {
    const cwd = this.projects.resolveCwd(params.projectId);
    return this.git.branches(cwd);
  }

  /**
   * The last commit of a thread whose folder is gone: its branch or, when that was deleted after a
   * merge, the commit its team run merged.
   */
  private async lastCommitOf({ worktree, team }: Thread, projectPath: string): Promise<string> {
    const branch = worktree?.branch ?? "";
    const merged = this.store
      .listTeamTasks(team?.runId ?? "")
      .find((task) => task.id === team?.taskId && task.branch === branch)?.reviewedCommit;
    for (const commit of [branch, merged ?? ""]) {
      const base = await this.git.mergeBase(projectPath, worktree?.baseRef ?? "", commit);
      if (base !== null) return commit;
    }
    throw new ConflictError(
      `The folder of this thread was removed and its branch ${branch} is gone, so its changes can't be shown.`,
    );
  }

  /** A root commit has no parent, so its whole tree is compared against the empty tree. */
  private async diffCommit(cwd: string, sha: string, options: DiffOptions): Promise<Diff> {
    try {
      return await this.git.diff(cwd, `${sha}^`, sha, options);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      return this.git.diff(cwd, EMPTY_TREE, sha, options);
    }
  }
}

function commitShaOf(params: RpcParams<"git.diff">): string {
  const sha = (params.commitSha ?? "").trim().toLowerCase();
  if (sha === "" || sha.startsWith("-") || !COMMIT_SHA.test(sha)) {
    throw new ValidationError(`"${sha}" is not a commit id`);
  }
  return sha;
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
