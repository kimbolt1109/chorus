import {
  buildReviewerPrompt,
  VerdictBlockSchema,
  type Project,
  type ReviewSeat,
  type ReviewVerdict,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { changedAgentSettings, settingsChangedReason } from "./agentSettings.js";
import type { RoundMaterial } from "./reviewRoundOpening.js";
import { pathsChangedSince, readOnlyHandoff } from "./teamHandoffs.js";
import type { TeamPersistence } from "./teamPersistence.js";
import type { HandoffRecorderPort } from "./teamPorts.js";
import type { TeamSessionPool } from "./teamSessionPool.js";
import { runStructuredTurn } from "./teamStructuredTurn.js";

export interface ReviewerTurnDeps {
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  git: WorkspaceGit;
  pool: TeamSessionPool;
  handoffs: HandoffRecorderPort;
}

export interface ReviewerTurnRequest {
  run: TeamRun;
  project: Project;
  task: TeamTask;
  round: number;
  reviewer: ReviewSeat;
  material: RoundMaterial;
  signal: AbortSignal;
  onVerdict: (verdict: ReviewVerdict) => void;
  /** Called as soon as the reviewer's session is closed, before its folder is looked at. */
  onClosed: () => void;
}

/** Opens one read-only reviewer on the finished work; throws when it gives no verdict. */
export async function askReviewer(
  deps: ReviewerTurnDeps,
  request: ReviewerTurnRequest,
): Promise<void> {
  const { run, project, task, round, reviewer, material, signal } = request;
  const { threads, pool, persistence } = deps;
  const { worktree } = material;
  const { profileId, model, effort } = reviewer.ref;
  const { title } = task.planned;
  const handoff = deps.handoffs.open(
    readOnlyHandoff(task, reviewer.ref, "verifier", `Review round ${round}: ${title}`),
  );
  let threadId: string | null = null;
  try {
    await assertSafeToOpen(deps, profileId, material);
    const thread = threads.createTeamThread({
      projectId: project.id,
      profileId,
      model: { model, effort },
      mode: "plan",
      title: `Reviewer R${round}: ${title}`,
      worktree,
      team: { runId: run.id, taskId: task.id, role: "reviewer" },
    });
    threadId = thread.id;
    const mcp = pool.mcpForThread({
      runId: run.id,
      taskId: task.id,
      threadId: thread.id,
      role: "reviewer",
      label: thread.title,
    });
    const outcome = await runStructuredTurn({
      threads,
      threadId: thread.id,
      prompt: buildReviewerPrompt({
        goal: run.goal,
        task: task.planned,
        result: material.result,
        baseRef: material.baseRef,
        round,
        previousIssues: material.previousIssues,
        checkOutput: material.check,
        baseCheck: material.base,
        alreadyFailing: material.alreadyFailing,
        passScore: run.options.passScore,
      }),
      tag: "chorus-verdict",
      schema: VerdictBlockSchema,
      mcpServers: mcp.mcpServers,
      signal,
    });
    if (!outcome.ok) throw new Error(outcome.reason);
    request.onVerdict({
      id: persistence.idGenerator(),
      taskId: task.id,
      round,
      reviewer: reviewer.ref,
      threadId: thread.id,
      independent: reviewer.independent,
      at: persistence.clock(),
      ...outcome.value,
    });
  } finally {
    if (threadId !== null) await pool.closeThread(threadId);
    request.onClosed();
    // The worker committed before review, so apart from what the check left behind, a dirty
    // worktree now is the reviewers' doing.
    await handoff.complete(async () => {
      if (worktree === null) return [];
      const dirty = await pathsChangedSince(deps.git, worktree.path, "HEAD");
      return dirty.filter((path) => !material.leftovers.has(path));
    });
  }
}

/** A reviewer who joined late can be one whose CLI loads env files, which the others' do not. */
async function assertSafeToOpen(
  { git, pool }: ReviewerTurnDeps,
  profileId: string,
  { worktree, isEnvFileChecked }: RoundMaterial,
): Promise<void> {
  if (worktree === null || isEnvFileChecked || !pool.readsProjectEnvFile(profileId)) return;
  const edited = await changedAgentSettings(git, worktree.path, worktree.baseRef, {
    envFile: true,
  });
  if (edited.length > 0) throw new Error(settingsChangedReason(edited));
}
