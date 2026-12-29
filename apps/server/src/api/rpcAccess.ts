import {
  ConflictError,
  type Attachment,
  type MaintenanceDiagnostics,
  type ModelSelection,
  type PreferencesPatch,
  type RpcMethod,
  type RpcMethods,
} from "@chorus/core";
import type { z } from "zod";

import type { AttachmentStorePort } from "@/domain/attachments/attachmentPort.js";
import type { RpcCallerContext } from "@/domain/auth/authPort.js";
import type { CouncilRunOptions } from "@/domain/council/councilPorts.js";
import type { Store } from "@/domain/persistence/store.js";
import {
  instructionRefusal,
  isAskModeOrLower,
  threadRefusal,
} from "@/domain/threads/restrictedTurn.js";
import type { ThreadSendOptions } from "@/domain/threads/threadPorts.js";

/**
 * What a paired device needs before it may call a method. This computer may call everything.
 * - view:     reads, or refreshes Uriel's own cache.
 * - converse: talks to an agent; without write access, only one Uriel lets change nothing that
 *             somebody has not approved (domain/threads/restrictedTurn.ts).
 * - write:    changes this computer or makes something run on it: needs write access.
 * - self:     a device acting on its own pairing; the handler checks which device.
 * - hostOnly: refused for every paired device, with this message. `notJoined` refuses it for a
 *             terminal that joined too: it could act as the host after its key has ended.
 */
export type RpcCapability =
  "view" | "converse" | "write" | "self" | { hostOnly: string; notJoined?: string };

const browseFolders = { hostOnly: "Only the host session can browse folders" };
/** Backend changes handle the owner's tokens and rewrite other tools' settings files. */
const changeBackends = { hostOnly: "Only this computer can change backends" };

/** Typed against every method, so a method added without a capability fails the build. */
export const RPC_CAPABILITIES: { readonly [M in RpcMethod]: RpcCapability } = {
  "projects.add": "write",
  "projects.update": "write",
  "projects.remove": "write",

  "folders.browse": browseFolders,
  "folders.search": browseFolders,

  "threads.create": "converse",
  "threads.send": "converse",
  "threads.interrupt": "converse",
  "threads.respond": "converse",
  "threads.update": "write",
  "threads.delete": "write",
  "threads.history": "view",
  "threads.fork": "write",
  "threads.revert": "write",
  "threads.listArchived": "view",
  "threads.promoteScratch": "write",
  "threads.move": "write",
  "threads.worktreeHealth": "view",
  "threads.recoverWorktree": "write",
  "threads.reorder": "write",

  "git.status": "view",
  "git.diff": "view",
  "git.commits": "view",
  "git.commit": "write",
  "git.push": "write",
  "git.openPullRequest": "write",
  "git.listPullRequests": "view",
  "git.getPullRequest": "view",
  "git.commentPullRequest": "write",
  "git.mergePullRequest": "write",
  "git.linkPullRequest": "write",
  "git.branches": "view",

  "files.search": "view",
  "files.read": "view",
  "files.write": "write",

  "preview.listLocalServers": "view",
  // The proxy it opens forwards every HTTP method to a server on this computer.
  "preview.open": "write",
  "preview.close": "write",

  "providers.probe": "write",
  "providers.refreshQuota": "write",
  "providers.saveProfile": "write",
  "providers.removeProfile": "write",

  "preferences.get": "view",
  "preferences.update": "write",

  "teams.create": "write",
  "teams.approvePlan": "write",
  "teams.rejectPlan": "write",
  "teams.assign": "write",
  "teams.retryTask": "write",
  "teams.skipTask": "write",
  "teams.post": "write",
  "teams.finish": "write",
  "teams.feedback": "write",
  "teams.cancel": "write",
  "teams.resume": "write",

  "terminals.open": "write",
  "terminals.input": "write",
  "terminals.resize": "write",
  "terminals.close": "write",

  "devices.createPairingCode": {
    hostOnly: "Only the host session can create pairing codes",
    notJoined: "A terminal that joined cannot pair a device. Do that in the Uriel it joined.",
  },
  "devices.list": "view",
  "devices.access": "view",
  "devices.revoke": "self",
  "devices.updatePermissions": {
    hostOnly: "Only the host session can update device permissions",
    notJoined:
      "A terminal that joined cannot change what a device may do. Do that in the Uriel it joined.",
  },

  "workflows.list": "view",
  "workflows.save": "write",
  "workflows.delete": "write",
  "workflows.start": "write",
  "workflows.resume": "write",
  "workflows.cancel": "write",
  "humanQueue.answer": "write",

  "schedules.list": "view",
  "schedules.save": "write",
  "schedules.delete": "write",
  "schedules.runNow": "write",
  "schedules.deliveries": "view",

  "usage.history": "view",
  "usage.summary": "view",
  "usage.rescan": "view",

  "backends.list": "view",
  "backends.save": changeBackends,
  "backends.remove": changeBackends,
  "backends.clone": changeBackends,
  "backends.test": "write",
  "backends.reveal": { hostOnly: "Only this computer can reveal a backend token" },
  "backends.useEverywhere": changeBackends,
  "backends.signIn": changeBackends,
  "backends.importSwitchboard": changeBackends,

  "timers.list": "view",
  "timers.create": "write",
  "timers.sendNow": "write",
  "timers.retry": "write",
  "timers.cancel": "write",
  "timers.cancelAll": "write",
  "timers.targets": "view",
  "timers.focusTarget": "write",

  "councils.start": "converse",
  "councils.list": "view",
  "councils.get": "view",
  "councils.followUp": "converse",
  "councils.cancel": "converse",

  "playbook.get": "view",
  "playbook.save": "write",
  "playbook.decide": "write",
  "playbook.reflect": "write",

  "projectFacts.list": "view",
  // Reads what would be written, but only somebody who may write it has a use for that.
  "projectFacts.propose": "write",
  "projectFacts.apply": "write",

  "mcpServers.list": "view",

  "orchestration.topology": "view",
  "orchestration.scorecard": "view",

  "maintenance.diagnostics": "view",
  "maintenance.reclaim": "write",
  "maintenance.stopChild": "write",
};

/** What the converse rules read about the thread being driven. */
export type ThreadLookup = Pick<Store, "getThread" | "getRequest" | "getRun" | "transaction">;

/** Tells an uploaded attachment from any other file on this computer. */
export type UploadCheck = Pick<AttachmentStorePort, "holds">;

export interface RpcAccessDeps {
  auth: { getDevicePermissions(deviceId: string | null): { filesystemWrite: boolean } };
  threadLookup: ThreadLookup;
  uploads: UploadCheck;
}

export const WRITE_REFUSAL = "This paired device does not have filesystem:write permission";

type Params<M extends RpcMethod> = z.output<(typeof RpcMethods)[M]["params"]>;

/** Refuses what the capability alone decides, before the parameters are even read. */
export function assertMayCall(
  method: RpcMethod,
  caller: RpcCallerContext,
  deps: RpcAccessDeps,
): void {
  const rule = RPC_CAPABILITIES[method];
  if (caller.joined === true && typeof rule === "object" && rule.notJoined !== undefined) {
    throw new ConflictError(rule.notJoined);
  }
  if (caller.deviceId === null) return;
  if (typeof rule === "object") throw new ConflictError(rule.hostOnly);
  if (rule === "write" && !mayWrite(caller, deps)) throw new ConflictError(WRITE_REFUSAL);
}

/**
 * A paired device may change every setting but the one that hands out a key to this computer. A
 * terminal that joined may only switch it off: its request could be handled after the owner's own.
 */
export function assertMayChange(patch: PreferencesPatch, caller: RpcCallerContext): void {
  if (patch.terminalJoin === undefined) return;
  if (caller.deviceId !== null) {
    throw new ConflictError("Only this computer can choose whether a terminal may join");
  }
  if (caller.joined === true && patch.terminalJoin) {
    throw new ConflictError(
      "A terminal that joined cannot let terminals join. Do that in the Uriel it joined.",
    );
  }
}

/**
 * A device without write access may talk to an agent only where nothing changes unless someone
 * who may write says so: ask mode or below, no team agent, no "always allow" given on the thread.
 * Allow rules saved in the CLI's own settings still apply in ask mode. A turn it sends is checked
 * again when it starts (see sendOptions). Refuses every converse method it has no rule for, and
 * returns the parameters to dispatch, without what would reach an agent it may not instruct.
 */
export function limitConverse(
  method: RpcMethod,
  params: unknown,
  caller: RpcCallerContext,
  deps: RpcAccessDeps,
): unknown {
  if (RPC_CAPABILITIES[method] !== "converse" || mayWrite(caller, deps)) return params;
  switch (method) {
    // A council's agents run read-only, with the owner's hooks, and have their approvals declined.
    case "councils.start": {
      const { voices = [], chair, thinker, verifier } = params as Params<"councils.start">;
      assertPlainModels([...voices.map((voice) => voice.model), chair, thinker, verifier]);
      return params;
    }
    case "councils.followUp":
    case "councils.cancel":
      return params;
    case "threads.create": {
      const { mode, worktree, light, model, message } = params as Params<"threads.create">;
      if (!isAskModeOrLower(mode)) refuse("start an agent above ask mode");
      if (worktree !== null) refuse("create a git worktree");
      // The owner's hooks may be what stops an agent, and a light thread runs without them.
      if (light === true) refuse("start a light thread");
      assertPlainModels([model]);
      assertUploaded(message?.attachments ?? [], deps);
      return params;
    }
    case "threads.send": {
      const { threadId, delivery, attachments } = params as Params<"threads.send">;
      // A running turn keeps the mode it started with, which may not be the thread's mode now.
      if (delivery === "steer") refuse("steer a running turn");
      refuseIf(instructionRefusal(deps.threadLookup, threadId));
      assertUploaded(attachments, deps);
      return params;
    }
    case "threads.interrupt": {
      // Stopping sends the agent nothing, so a standing grant does not stand in the way.
      const { threadId } = params as Params<"threads.interrupt">;
      const thread = deps.threadLookup.getThread(threadId);
      refuseIf(thread === null ? null : threadRefusal(thread));
      return params;
    }
    case "threads.respond":
      return limitDecision(params as Params<"threads.respond">, deps);
    default:
      refuse("do that");
  }
}

/** Such a device may turn a request down anywhere, but may instruct only the agents it can drive. */
function limitDecision(
  params: Params<"threads.respond">,
  deps: RpcAccessDeps,
): Params<"threads.respond"> {
  const { threadId, requestId, decision } = params;
  if (decision.type === "answers") {
    refuseIf(replyRefusal(threadId, requestId, deps));
    return params;
  }
  if (decision.type === "option" && !isRejection(threadId, requestId, decision.optionId, deps)) {
    refuse("approve");
  }
  // A note reaches the agent as the user's words, so it goes only where this device may send them.
  if (decision.note === undefined || replyRefusal(threadId, requestId, deps) === null) {
    return params;
  }
  const bare =
    decision.type === "decline"
      ? { type: decision.type }
      : { type: decision.type, optionId: decision.optionId };
  return { ...params, decision: bare };
}

function isRejection(
  threadId: string,
  requestId: string,
  optionId: string,
  deps: RpcAccessDeps,
): boolean {
  const request = deps.threadLookup.getRequest(threadId, requestId)?.request;
  const option =
    request?.kind === "approval"
      ? request.options.find((candidate) => candidate.id === optionId)
      : undefined;
  return option?.kind === "reject_once" || option?.kind === "reject_always";
}

/** What sending words into the turn that asked would take that the device lacks, or null. */
function replyRefusal(threadId: string, requestId: string, deps: RpcAccessDeps): string | null {
  const request = deps.threadLookup.getRequest(threadId, requestId);
  const turn = request === null ? null : deps.threadLookup.getRun(request.runId);
  // A turn already running keeps the mode it started in, whatever the thread says now.
  if (turn !== null && !isAskModeOrLower(turn.mode)) return "answer a turn running above ask mode";
  return instructionRefusal(deps.threadLookup, threadId);
}

/** Some CLIs would read a model name that starts with a dash as an option of its own. */
function assertPlainModels(selections: readonly (ModelSelection | undefined)[]): void {
  if (selections.some((selection) => selection?.model.startsWith("-"))) {
    refuse("use a model name that starts with a dash");
  }
}

/** An attachment is read from disk and handed to the agent, so it has to be an uploaded one. */
function assertUploaded(attachments: readonly Attachment[], deps: RpcAccessDeps): void {
  if (!attachments.every((attachment) => deps.uploads.holds(attachment.path))) {
    refuse("attach a file that was not uploaded");
  }
}

/** How a turn this caller sends has to be carried; nothing to add for one who may write. */
export function sendOptions(
  caller: RpcCallerContext,
  deps: Pick<RpcAccessDeps, "auth">,
  isComposed = false,
): ThreadSendOptions | undefined {
  if (!mayWrite(caller, deps)) return { withoutWriteAccess: true };
  return isComposed ? undefined : { fromOwner: true };
}

/** What to tell the council service about this caller; nothing to add for one who may write. */
export function councilOptions(
  caller: RpcCallerContext,
  deps: Pick<RpcAccessDeps, "auth">,
): [options?: CouncilRunOptions] {
  return mayWrite(caller, deps) ? [] : [{ withoutWriteAccess: true }];
}

/** Whether this caller may change this computer, and so may see what would let it. */
export function mayWrite(caller: RpcCallerContext, deps: Pick<RpcAccessDeps, "auth">): boolean {
  // Read on every call, so toggling the permission applies without a reconnect.
  return (
    caller.deviceId === null || deps.auth.getDevicePermissions(caller.deviceId).filesystemWrite
  );
}

/** The diagnostics for a device that may not watch terminals: it is not told which are open. */
export function withoutTerminals(diagnostics: MaintenanceDiagnostics): MaintenanceDiagnostics {
  const activeChildren = diagnostics.activeChildren.filter((child) => child.kind !== "terminal");
  return { ...diagnostics, activeChildren };
}

function refuseIf(action: string | null): void {
  if (action !== null) refuse(action);
}

function refuse(action: string): never {
  throw new ConflictError(`${WRITE_REFUSAL}, so it cannot ${action}`);
}
