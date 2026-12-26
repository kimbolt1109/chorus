import {
  clampPermissionMode,
  ConflictError,
  type PermissionMode,
  type RpcMethod,
  type RpcMethods,
} from "@chorus/core";
import type { z } from "zod";

import type { RpcCallerContext } from "@/domain/auth/authPort.js";
import type { Store } from "@/domain/persistence/store.js";

/**
 * What a paired device needs before it may call a method. This computer may call everything.
 * - view:     reads, or refreshes Uriel's own cache.
 * - converse: talks to an agent; without write access, only one that cannot change anything alone.
 * - write:    changes this computer or makes something run on it: needs write access.
 * - self:     a device acting on its own pairing; the handler checks which device.
 * - hostOnly: refused for every paired device, with this message.
 */
export type RpcCapability = "view" | "converse" | "write" | "self" | { hostOnly: string };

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

  "terminals.open": "write",
  "terminals.input": "write",
  "terminals.resize": "write",
  "terminals.close": "write",

  "devices.createPairingCode": { hostOnly: "Only the host session can create pairing codes" },
  "devices.list": "view",
  "devices.revoke": "self",
  "devices.updatePermissions": {
    hostOnly: "Only the host session can update device permissions",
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

  "orchestration.topology": "view",
  "orchestration.scorecard": "view",

  "maintenance.diagnostics": "view",
  "maintenance.reclaim": "write",
  "maintenance.stopChild": "write",
};

/** What the converse rules read about the thread being driven. */
export type ThreadLookup = Pick<Store, "getThread" | "getRequest">;

export interface RpcAccessDeps {
  auth: { getDevicePermissions(deviceId: string | null): { filesystemWrite: boolean } };
  threadLookup: ThreadLookup;
}

const WRITE_REFUSAL = "This paired device does not have filesystem:write permission";

/** In this mode and below, an agent changes nothing until somebody approves it. */
const HIGHEST_UNATTENDED_MODE: PermissionMode = "ask";

type Params<M extends RpcMethod> = z.output<(typeof RpcMethods)[M]["params"]>;

/** Refuses what the capability alone decides, before the parameters are even read. */
export function assertMayCall(
  method: RpcMethod,
  caller: RpcCallerContext,
  deps: RpcAccessDeps,
): void {
  if (caller.deviceId === null) return;
  const rule = RPC_CAPABILITIES[method];
  if (typeof rule === "object") throw new ConflictError(rule.hostOnly);
  if (rule === "write" && !mayWrite(caller, deps)) throw new ConflictError(WRITE_REFUSAL);
}

/**
 * A device without write access may talk to an agent only where nothing changes unless someone
 * who may write says so. Refuses every converse method it has no rule for.
 */
export function assertMayConverse(
  method: RpcMethod,
  params: unknown,
  caller: RpcCallerContext,
  deps: RpcAccessDeps,
): void {
  if (RPC_CAPABILITIES[method] !== "converse" || mayWrite(caller, deps)) return;
  switch (method) {
    // A council's agents run read-only and have their approvals declined.
    case "councils.start":
    case "councils.followUp":
    case "councils.cancel":
      return;
    case "threads.create": {
      const { mode, worktree } = params as Params<"threads.create">;
      if (!isUnattendedSafe(mode)) refuse("start an agent above ask mode");
      if (worktree !== null) refuse("create a git worktree");
      return;
    }
    case "threads.send": {
      const { threadId, delivery } = params as Params<"threads.send">;
      // A running turn keeps the mode it started with, which may not be the thread's mode now.
      if (delivery === "steer") refuse("steer a running turn");
      assertDrivable(threadId, deps);
      return;
    }
    case "threads.interrupt":
      assertDrivable((params as Params<"threads.interrupt">).threadId, deps);
      return;
    case "threads.respond":
      assertMayDecide(params as Params<"threads.respond">, deps);
      return;
    default:
      refuse("do that");
  }
}

function assertMayDecide(params: Params<"threads.respond">, deps: RpcAccessDeps): void {
  const { threadId, requestId, decision } = params;
  if (decision.type === "decline") return;
  if (decision.type === "answers") {
    assertDrivable(threadId, deps);
    return;
  }
  const request = deps.threadLookup.getRequest(threadId, requestId)?.request;
  const option =
    request?.kind === "approval"
      ? request.options.find((candidate) => candidate.id === decision.optionId)
      : undefined;
  if (option?.kind !== "reject_once" && option?.kind !== "reject_always") refuse("approve");
}

/** A team agent is refused in any mode: its team tools start workers that may write. */
function assertDrivable(threadId: string, deps: RpcAccessDeps): void {
  const thread = deps.threadLookup.getThread(threadId);
  // An unknown thread is the service's to report.
  if (thread === null) return;
  if (thread.team !== null) refuse("drive a team agent");
  if (!isUnattendedSafe(thread.mode)) refuse("drive an agent above ask mode");
}

function isUnattendedSafe(mode: PermissionMode): boolean {
  return clampPermissionMode(mode, HIGHEST_UNATTENDED_MODE) === mode;
}

function mayWrite(caller: RpcCallerContext, deps: RpcAccessDeps): boolean {
  // Read on every call, so toggling the permission applies without a reconnect.
  return (
    caller.deviceId === null || deps.auth.getDevicePermissions(caller.deviceId).filesystemWrite
  );
}

function refuse(action: string): never {
  throw new ConflictError(`${WRITE_REFUSAL}, so it cannot ${action}`);
}
