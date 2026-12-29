import {
  ProviderError,
  UnsupportedError,
  ValidationError,
  type Failure,
  type ModelSelection,
  type PermissionMode,
  type ProviderCapabilities,
  type ProviderSession,
  type Thread,
} from "@chorus/core";

import type { StoreWrites } from "@/domain/streams/unitOfWork.js";

import { startsLight } from "./leanSession.js";
import { emitThreadEvent, emitThreadUpsert } from "./threadRecovery.js";

/** What a session runs with: what it was opened with, and every change it has accepted since. */
export interface SessionSettings {
  model: ModelSelection;
  mode: PermissionMode;
}

/** A change the CLI said no to. A new session would be asked for the same and refuse it too. */
export interface RefusedSetting {
  change: Partial<SessionSettings>;
  error: Error;
}

/** What a thread's session runs with, and the model that last completed a turn. */
export interface ModelInUse {
  readonly threadId: string;
  sessionProfileId: string | null;
  sessionSettings: SessionSettings | null;
  workingModel: { profileId: string; model: ModelSelection } | null;
}

/** The code Codex gives a turn whose model does not exist or is not open to the account. */
const MODEL_NOT_FOUND = "modelNotFound";

const REFUSALS: ReadonlySet<Failure["class"]> = new Set([
  "provider_error",
  "permission_error",
  "validation_error",
]);

export function settingsOf({ model, mode }: Thread): SessionSettings {
  return { model, mode };
}

/** The settings a live session cannot change; a different value needs a new session. */
export function pinnedSettingsKey(capabilities: ProviderCapabilities, thread: Thread): string {
  return JSON.stringify([
    // Full access can only be had from the start, so a session opened without it cannot switch to it.
    capabilities.supportsModeSwitch ? thread.mode === "full" : thread.mode,
    capabilities.supportsModelSwitch ? null : thread.model,
    startsLight(thread, capabilities),
  ]);
}

/** Whether a live session was opened light; its thread may have been switched back since. */
export function isPinnedLight(pinnedKey: string): boolean {
  const [, , isLight] = JSON.parse(pinnedKey) as unknown[];
  return isLight === true;
}

/**
 * Whether a live session can take the next turn of its thread. Work it still runs in the background
 * would end with it, so a switch to or from light waits until that is done.
 */
export function keepsPinnedSettings(
  capabilities: ProviderCapabilities,
  live: { pinnedKey: string; hasBackgroundWork: boolean },
  thread: Thread,
): boolean {
  if (live.pinnedKey === pinnedSettingsKey(capabilities, thread)) return true;
  const unswitched = { ...thread, light: thread.light !== true };
  return live.hasBackgroundWork && live.pinnedKey === pinnedSettingsKey(capabilities, unswitched);
}

/**
 * Brings a session to the model and mode its thread has now, right before a turn. A change made
 * while the session was opening or working had nobody to tell then, and a device without write
 * access is let through on the thread's mode alone, so the session must not stay above it.
 */
export async function matchSettings(
  session: ProviderSession,
  runs: SessionSettings,
  wanted: () => SessionSettings | null,
): Promise<RefusedSetting | null> {
  for (;;) {
    const target = wanted();
    const change = target === null ? null : nextChange(session.capabilities, runs, target);
    if (change === null) return null;
    const refused = await tell(session, change);
    if (refused !== null) return refused;
    Object.assign(runs, change);
  }
}

/** Tells the session one change; null when it took it. Throws when the session itself is broken. */
export async function tell(
  session: ProviderSession,
  change: Partial<SessionSettings>,
): Promise<RefusedSetting | null> {
  try {
    if (change.model !== undefined) await session.setModel(change.model);
    if (change.mode !== undefined) await session.setMode(change.mode);
    return null;
  } catch (error) {
    if (isRefusal(error)) return { change, error };
    throw error;
  }
}

function nextChange(
  { supportsModelSwitch, supportsModeSwitch }: ProviderCapabilities,
  runs: SessionSettings,
  target: SessionSettings,
): Partial<SessionSettings> | null {
  // Tightening the mode comes first, so that no turn waits above it for a model.
  // Full access can only be had from the start; the next message opens a session that has it.
  if (supportsModeSwitch && target.mode !== runs.mode && target.mode !== "full") {
    return { mode: target.mode };
  }
  return supportsModelSwitch && !isSameModel(target.model, runs.model)
    ? { model: target.model }
    : null;
}

function isRefusal(error: unknown): error is Error {
  if (error instanceof ProviderError) return REFUSALS.has(error.failure.class);
  return error instanceof ValidationError || error instanceof UnsupportedError;
}

function isSameModel(a: ModelSelection, b: ModelSelection): boolean {
  return a.model === b.model && a.effort === b.effort;
}

/** Puts a refused model or mode back to what the session runs, unless it was changed again. */
export function putBackRefused(
  { unitOfWork, clock }: { unitOfWork: StoreWrites; clock: () => string },
  threadId: string,
  { change }: Pick<RefusedSetting, "change">,
  runs: SessionSettings,
): void {
  unitOfWork.run((tx) => {
    const thread = tx.getThread(threadId);
    if (thread === null) return;
    const model = change.model !== undefined && isSameModel(thread.model, change.model);
    const mode = change.mode !== undefined && thread.mode === change.mode;
    if (!model && !mode) return;
    const updated: Thread = {
      ...thread,
      ...(model ? { model: runs.model } : {}),
      ...(mode ? { mode: runs.mode } : {}),
      updatedAt: clock(),
    };
    tx.putThread(updated);
    emitThreadUpsert(tx, updated);
  });
}

/**
 * Codex takes any model and only says in the turn that it cannot use it. The thread then goes back
 * to the model that worked last with this provider, if any did since the server started.
 */
export function settleModel(
  deps: { unitOfWork: StoreWrites; clock: () => string },
  use: ModelInUse,
  { status, failure }: { status: string; failure: Failure | null },
): void {
  const { threadId, sessionProfileId: profileId, sessionSettings: runs, workingModel } = use;
  if (profileId === null || runs === null) return;
  if (status === "completed") {
    use.workingModel = { profileId, model: runs.model };
  } else if (failure?.code === MODEL_NOT_FOUND && workingModel?.profileId === profileId) {
    const { model } = workingModel;
    putBackRefused(deps, threadId, { change: { model: runs.model } }, { ...runs, model });
  }
}

/** Keeps the model and mode a turn really runs with, which may differ from when it was queued. */
export function recordTurnSettings(
  unitOfWork: StoreWrites,
  runId: string,
  { model, mode }: SessionSettings,
): void {
  unitOfWork.run((tx) => {
    const run = tx.getRun(runId);
    if (run === null || (isSameModel(run.model, model) && run.mode === mode)) return;
    const updated = { ...run, model, mode };
    tx.putRun(updated);
    emitThreadEvent(tx, run.threadId, { type: "run.upserted", run: updated });
  });
}
