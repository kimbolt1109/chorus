import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { pathsPutBack, tellOfLinks } from "@/domain/git/restoreLinks.js";
import type { RestoreResult, WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { FolderRestores } from "@/domain/threads/folderRestores.js";
import type { Logger } from "@/lib/logger.js";

import { ignoredAgentSettings, readAgentSettings } from "./agentSettings.js";
import type { LeftByChecks } from "./leftByChecks.js";
import { copySettings, putSettingsBack, type SettingsCopies } from "./settingsCopies.js";
import { nameFiles } from "./taskFolders.js";
import { pathsChangedSince } from "./teamHandoffs.js";
import { tryAgain, type StepRetryOptions } from "./transientRetry.js";

/** The pauses between the tries to put files back: two minutes, for a disk that is full for a while. */
const PUT_BACK_PAUSES_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 60_000];

export interface CheckScope {
  cwd: string;
  /** Checkpoint name prefix, such as `team/<run>/<task>`. */
  scope: string;
  /** The agent settings the project itself put in `cwd`, each with its digest. They stay as they are. */
  given: ReadonlyMap<string, string>;
  /** Told what was put back and where its copy is. */
  onReplaced: (note: string) => void;
  /**
   * Holds up the turns that would begin in `cwd` while its files are put back: a teammate may ask
   * its agent something, or the owner may write to it, and what they do would be taken away.
   */
  restores: Pick<FolderRestores, "run">;
}

interface CheckToRun<T> extends CheckScope, Pick<StepRetryOptions, "signal" | "sleep"> {
  work: () => Promise<T>;
  /** Told when the files could not be put back; it has to be settled before `cwd` is used again. */
  left: Pick<LeftByChecks, "note">;
  logger: Logger;
}

const beforeCheck = (scope: string): string => `${scope}/check`;
/** There while the check runs in a folder that had ignored agent settings somebody wrote. */
const hadSettings = (scope: string): string => `${scope}/check-settings`;

/**
 * Runs `work` in `cwd`, then puts the files back as they were before it, so nothing a check writes is
 * ever committed. What the restore removes is first kept in a checkpoint of its own, because someone
 * may have edited a file while the command ran; without that copy nothing is removed. A link to a
 * folder that the check made stays, and the note names it (see `restoreCheckpoint`).
 *
 * What git ignores stays, but for agent settings, such as a .env the check copies into place. An agent
 * opened there would load them, and whoever worked there would be blamed for them. New ones go, and
 * those the project itself had put there are as they were again.
 */
export async function runAndRestore<T>(git: WorkspaceGit, input: CheckToRun<T>): Promise<T> {
  const { cwd, scope, given } = input;
  const tree = await git.createCheckpoint(cwd, beforeCheck(scope), "before the check");
  const found = await readAgentSettings(git, cwd, tree, { envFile: true });
  const settings = [...found.keys()];
  const own = settings.filter((file) => given.get(file) === found.get(file));
  const copies = await copySettings(cwd, own);
  if (settings.length > own.length) {
    await git.createCheckpoint(
      cwd,
      hadSettings(scope),
      "agent settings were there before the check",
    );
  }
  try {
    return await input.work();
  } finally {
    await putBackOrNote(git, input, { tree, settings, copies });
  }
}

/** Tries for a while, in which nobody's turn begins in the folder. */
async function putBackOrNote(
  git: WorkspaceGit,
  input: CheckToRun<unknown>,
  before: BeforeCheck,
): Promise<void> {
  const { cwd, scope, left, logger, restores, signal, sleep } = input;
  let hasTried = false;
  let isTold = false;
  const onReplaced = (note: string) => {
    // A second try finds only what the first one left, so the first copy is the whole one.
    if (!isTold) input.onReplaced(note);
    isTold = true;
  };
  // Without its checkpoint all is back, and once the folder has moved on its files are newer work.
  const isStillDue = async () =>
    existsSync(cwd) && (await git.isAncestor(cwd, "HEAD", beforeCheck(scope)));
  const attempt = async () => {
    if (hasTried && !(await isStillDue())) return;
    hasTried = true;
    await putBackNow(git, { ...input, onReplaced }, before);
  };
  const onRetry = (error: unknown) =>
    logger.warn("could not put the worktree back after the check; trying again", { cwd, error });
  try {
    const tries = () => tryAgain(attempt, PUT_BACK_PAUSES_MS, { sleep, signal, onRetry });
    await restores.run(cwd, tries);
  } catch (error) {
    logger.warn("could not put the worktree back after the check", { cwd, error });
    left.note(cwd, () => restores.run(cwd, attempt));
  }
}

/** Whether a check of `scope` began and its files were never put back; `cwd` is any folder there is. */
export function isCheckCutOff(git: WorkspaceGit, cwd: string, scope: string): Promise<boolean> {
  return git.isAncestor(cwd, beforeCheck(scope), beforeCheck(scope));
}

/**
 * Puts back what a check left in `cwd` when the server died before it could. Nothing to do when no
 * check was cut off there, or when the folder has moved on since: then its files are newer work.
 */
export async function undoInterruptedCheck(git: WorkspaceGit, input: CheckScope): Promise<void> {
  const { cwd, scope, given } = input;
  if (!(await git.isAncestor(cwd, "HEAD", beforeCheck(scope)))) return;
  const hadSome = await git.isAncestor(cwd, hadSettings(scope), hadSettings(scope));
  await putBack(git, input, { settings: hadSome ? "unknown" : [...given.keys()] });
}

interface BeforeCheck {
  /** The files as they were; omitted, they are read once they are back. */
  tree?: string;
  /** The ignored agent settings there were. With "unknown" ones the check's own stay as well. */
  settings: readonly string[] | "unknown";
  /** Those of the project's own; none are known after a restart. */
  copies?: SettingsCopies;
}

function putBack(git: WorkspaceGit, scope: CheckScope, before: BeforeCheck): Promise<void> {
  return scope.restores.run(scope.cwd, () => putBackNow(git, scope, before));
}

async function putBackNow(
  git: WorkspaceGit,
  { cwd, scope, onReplaced }: CheckScope,
  { tree, settings, copies }: BeforeCheck,
): Promise<void> {
  const before = beforeCheck(scope);
  const changed = await pathsChangedSince(git, cwd, before);
  let copy: string | null = null;
  if (changed.length > 0) {
    const name = `${scope}/replaced-${randomUUID().slice(0, 8)}`;
    copy = await git.createCheckpoint(cwd, name, "changed while the check ran", {
      beforeRestoring: before,
    });
  }
  let links: RestoreResult = { left: [], unlinked: [] };
  try {
    links = await git.restoreCheckpoint(cwd, before);
  } finally {
    if (copy !== null) onReplaced(replacedNote(changed, copy, links));
  }
  if (copies !== undefined) await putSettingsBack(cwd, copies);
  if (settings !== "unknown") {
    const now = await ignoredAgentSettings(git, cwd, tree ?? (await git.snapshot(cwd)));
    const made = now.filter((file) => !settings.includes(file));
    if (made.length > 0) await git.deleteFiles(cwd, made);
  }
  // Last, because another try starts from it.
  await git.deleteCheckpoints(cwd, before);
  if (settings === "unknown" || settings.length > 0) {
    await git.deleteCheckpoints(cwd, hadSettings(scope));
  }
}

function replacedNote(changed: readonly string[], commit: string, links: RestoreResult): string {
  const back = pathsPutBack(changed, links);
  const copy = `A copy is in commit ${commit.slice(0, 12)}`;
  const start = "files changed while the check ran";
  if (back.length === 0) return [`${start}.`, ...tellOfLinks(links), copy].join(" ");
  return [`${start} (${nameFiles(back)}) and were put back.`, ...tellOfLinks(links), copy].join(
    " ",
  );
}
