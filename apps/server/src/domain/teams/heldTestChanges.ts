import {
  buildTestChangeReviewPrompt,
  findWeakenedTests,
  pickReviewers,
  VerdictBlockSchema,
  withoutReserve,
  type ModelRef,
  type Project,
  type TeamRun,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import type { Logger } from "@/lib/logger.js";

import { settingsChangedReason } from "./agentSettings.js";
import { renderDiff } from "./candidateEvidence.js";
import type { FolderSettings } from "./folderSettings.js";
import { buildRoutingContext, type AccountStates } from "./teamPersistence.js";
import { runStructuredTurn } from "./teamStructuredTurn.js";

/** The second opinion reads at most this much of the helper's change; it can run git for the rest. */
const PROMPT_DIFF_CHARS = 48_000;
const NAMED_FINDINGS = 5;

export interface HeldTestChangeDeps {
  git: WorkspaceGit;
  folderSettings: Pick<FolderSettings, "changed">;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  accounts?: AccountStates;
  logger: Logger;
  onNotice?: (runId: string, text: string) => void;
  /** Records why the run now waits for the owner. */
  onHeld?: (runId: string, reason: string) => void;
}

/** One turn of a resolver or fixer in the integration folder. */
export interface HelperChange {
  run: TeamRun;
  project: Project;
  /** The task whose merge the resolver worked on; null for a fixer. */
  task: { id: string; plannedId: string } | null;
  helper: "resolver" | "fixer";
  author: ModelRef;
  cwd: string;
  /** The files as they were before the turn: a commit or a tree. */
  from: string;
  signal?: AbortSignal;
}

export interface HeldTestChange {
  reason: string;
  /** Asks an agent of another provider about the change; posts what it says. Never throws. */
  secondOpinion: () => Promise<void>;
}

/**
 * Looks for tests the turn deleted or switched off. When it finds some, the run is marked as waiting
 * for the owner before anything is committed, and the reason is posted.
 */
export async function holdTestChanges(
  deps: HeldTestChangeDeps,
  change: HelperChange,
): Promise<HeldTestChange | null> {
  const diff = await deps.git.diff(change.cwd, change.from, "worktree");
  const findings = findWeakenedTests(diff);
  if (findings.length === 0) return null;
  const { run, task, helper } = change;
  const who =
    helper === "resolver"
      ? `The conflict resolver of task "${task?.plannedId ?? "unknown"}"`
      : "The integration fixer";
  const named = findings.slice(0, NAMED_FINDINGS).join("; ");
  const more =
    findings.length > NAMED_FINDINGS ? ` and ${findings.length - NAMED_FINDINGS} more` : "";
  const reason = `${who} weakened the tests, so this run needs your approval: ${named}${more}`;
  deps.onHeld?.(run.id, reason);
  deps.onNotice?.(run.id, reason);
  const rendered = renderDiff(diff);
  const shown =
    rendered.length > PROMPT_DIFF_CHARS
      ? `${rendered.slice(0, PROMPT_DIFF_CHARS)}\n(cut here: over the size limit)`
      : rendered;
  return { reason, secondOpinion: () => askSecondOpinion(deps, change, findings, shown) };
}

/** Adds what the owner is being asked to approve to the summary they read. */
export function withApprovalNotes(summary: string, held: readonly string[]): string {
  if (held.length === 0) return summary;
  return `${summary}\n\n## Needs your approval\n${held.map((reason) => `- ${reason}`).join("\n")}`;
}

async function askSecondOpinion(
  deps: HeldTestChangeDeps,
  change: HelperChange,
  findings: readonly string[],
  diff: string,
): Promise<void> {
  const { run, project, helper, author, cwd, signal } = change;
  const say = (text: string): void => deps.onNotice?.(run.id, text);
  try {
    const routing = withoutReserve(
      buildRoutingContext({
        entries: deps.providers.listEntries(),
        now: Date.now(),
        options: run.options,
        accounts: deps.accounts,
      }),
    );
    const [reviewer] = pickReviewers(author, run.options.routing.reviewers, 1, routing);
    if (reviewer === undefined) {
      say("No reviewer from another provider is available for the change to the tests.");
      return;
    }
    const { profileId, model, effort } = reviewer.ref;
    const place = { path: cwd, baseRef: run.baseRef ?? change.from };
    const envFile = deps.providers.getEntry(profileId)?.capabilities.readsProjectEnvFile === true;
    const edited = await deps.folderSettings.changed(run.id, place, envFile);
    if (edited.length > 0) {
      say(`No second opinion on the change to the tests. ${settingsChangedReason(edited)}.`);
      return;
    }
    const thread = deps.threads.createTeamThread({
      projectId: project.id,
      profileId,
      model: { model, effort },
      mode: "plan",
      title: "Second opinion on the test changes",
      worktree: { path: cwd, branch: run.integrationBranch ?? "HEAD", baseRef: change.from },
      team: { runId: run.id, taskId: change.task?.id ?? null, role: "reviewer" },
    });
    try {
      const outcome = await runStructuredTurn({
        threads: deps.threads,
        threadId: thread.id,
        prompt: buildTestChangeReviewPrompt({ goal: run.goal, helper, findings, diff }),
        tag: "chorus-verdict",
        schema: VerdictBlockSchema,
        signal,
        isAwaited: true,
      });
      if (!outcome.ok) {
        if (signal?.aborted !== true) {
          say(`The second opinion on the change to the tests did not finish: ${outcome.reason}`);
        }
        return;
      }
      const { decision, score, summary } = outcome.value;
      say(
        `Second opinion on the change to the tests (${profileId}): ${decision}, score ${score}. ${summary}`,
      );
    } finally {
      await deps.threads.closeThreadSession(thread.id).catch(() => undefined);
    }
  } catch (error) {
    deps.logger.warn("could not get a second opinion on a test change", { runId: run.id, error });
    say("The second opinion on the change to the tests could not be taken.");
  }
}
