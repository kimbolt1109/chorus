import {
  AppError,
  ConflictError,
  NotFoundError,
  RpcMethods,
  ValidationError,
  type CouncilStartParams,
  type RpcMethod,
  type RpcResult,
  type WireError,
} from "@chorus/core";
import type { z } from "zod";

import type { AuthServicePort, RpcCallerContext } from "@/domain/auth/authPort.js";
import { HOST_CALLER } from "@/domain/auth/authPort.js";
import type {
  ScheduleServicePort,
  WorkflowServicePort,
} from "@/domain/automation/automationPorts.js";
import type { BackendServicePort } from "@/domain/backends/backendServicePort.js";
import type { CouncilServicePort, CreateCouncilInput } from "@/domain/council/councilPorts.js";
import type { FolderServicePort } from "@/domain/folders/folderPorts.js";
import type { MaintenanceServicePort } from "@/domain/maintenance/maintenancePort.js";
import type { OrchestrationService } from "@/domain/orchestration/orchestrationService.js";
import type { PreviewServicePort } from "@/domain/preview/previewPort.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TeamServicePort } from "@/domain/teams/teamPorts.js";
import type { PlaybookServicePort } from "@/domain/playbook/playbookPorts.js";
import type { TimerServicePort } from "@/domain/timers/timerServicePort.js";
import type { TerminalServicePort } from "@/domain/terminals/terminalPort.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import type { UsageHistoryPort } from "@/domain/usage/usagePort.js";
import type { UsageSummaryServicePort } from "@/domain/usage/usageSummaryPort.js";

/** Re-exported so api callers get the caller type from the router they dispatch through. */
export type { RpcCallerContext };

export interface RpcRouterDeps {
  projects: ProjectServicePort;
  providers: ProviderRegistryPort;
  threads: ThreadServicePort;
  teams: TeamServicePort;
  terminals: TerminalServicePort;
  auth: AuthServicePort;
  workflows: WorkflowServicePort;
  schedules: ScheduleServicePort;
  preview: PreviewServicePort;
  usage: UsageHistoryPort;
  maintenance: MaintenanceServicePort;
  orchestration: Pick<OrchestrationService, "getTopologySnapshot" | "computeModelScorecard">;
  usageSummary: UsageSummaryServicePort;
  backends: BackendServicePort;
  timers: Pick<
    TimerServicePort,
    "list" | "create" | "sendNow" | "retry" | "cancel" | "cancelAll" | "targets" | "focusTarget"
  >;
  councils: Pick<CouncilServicePort, "start" | "list" | "get" | "startFollowUp" | "cancel">;
  playbook: Pick<PlaybookServicePort, "snapshot" | "save" | "decide" | "reflect">;
  folders: FolderServicePort;
}

export interface RpcRouter {
  /** The third argument defaults to the host caller, so internal calls keep working. */
  dispatch(method: string, params: unknown, caller?: RpcCallerContext): Promise<unknown>;
}

type RpcHandlerMap = {
  [M in RpcMethod]: (
    params: z.output<(typeof RpcMethods)[M]["params"]>,
    caller: RpcCallerContext,
  ) => Promise<RpcResult<M>> | RpcResult<M>;
};

export function createRpcRouter(deps: RpcRouterDeps): RpcRouter {
  const handlers: RpcHandlerMap = {
    "projects.add": (params) => deps.projects.addProject(params),
    "projects.update": (params) => deps.projects.updateProject(params),
    "projects.remove": (params) => deps.projects.removeProject(params),

    "folders.browse": (params, caller) => {
      requireHostSession(caller);
      return deps.folders.browse(params);
    },
    "folders.search": (params, caller) => {
      requireHostSession(caller);
      // Only the host gets here, so every search shares one key: a newer one replaces an older one.
      return deps.folders.search(params, "host");
    },

    "threads.create": (params) => deps.threads.create(params),
    "threads.send": (params) => deps.threads.send(params),
    "threads.interrupt": (params) => deps.threads.interrupt(params),
    "threads.respond": (params) => deps.threads.respond(params),
    "threads.update": (params) => deps.threads.update(params),
    "threads.delete": (params) => deps.threads.delete(params),
    "threads.history": (params) => deps.threads.history(params),
    "threads.fork": (params) => deps.threads.fork(params),
    "threads.revert": (params) => deps.threads.revert(params),
    "threads.listArchived": (params) => deps.threads.listArchived(params),
    "threads.promoteScratch": (params) => deps.threads.promoteScratch(params),
    "threads.move": (params) => deps.threads.move(params),
    "threads.worktreeHealth": (params) => deps.threads.worktreeHealth(params),
    "threads.recoverWorktree": (params) => deps.threads.recoverWorktree(params),
    "threads.reorder": (params) => deps.threads.reorder(params),

    "git.status": (params) => deps.threads.gitStatus(params),
    "git.diff": (params) => deps.threads.gitDiff(params),
    "git.commits": (params) => deps.threads.gitCommits(params),
    "git.commit": (params) => deps.threads.gitCommit(params),
    "git.push": (params) => deps.threads.gitPush(params),
    "git.openPullRequest": (params) => deps.threads.gitOpenPullRequest(params),
    "git.listPullRequests": (params) => deps.threads.gitListPullRequests(params),
    "git.getPullRequest": (params) => deps.threads.gitGetPullRequest(params),
    "git.commentPullRequest": (params) => deps.threads.gitCommentPullRequest(params),
    "git.mergePullRequest": (params) => deps.threads.gitMergePullRequest(params),
    "git.linkPullRequest": (params) => deps.threads.gitLinkPullRequest(params),
    "git.branches": (params) => deps.threads.gitBranches(params),

    "files.search": (params) => deps.projects.searchFiles(params),
    "files.read": (params) => deps.projects.readFile(params),
    "files.write": (params, caller) => {
      // Read on every call: toggling the permission applies immediately without a reconnect.
      const permissions = deps.auth.getDevicePermissions(caller.deviceId);
      if (!permissions.filesystemWrite) {
        throw new ConflictError("This paired device does not have filesystem:write permission");
      }
      return deps.projects.writeFile(params, { deviceId: caller.deviceId, permissions });
    },

    "preview.listLocalServers": () => deps.preview.listLocalServers(),
    "preview.open": (params, caller) => deps.preview.open(params, caller.deviceId),
    "preview.close": (params) => deps.preview.close(params),

    "providers.probe": (params) => deps.providers.probe(params.profileId),
    "providers.refreshQuota": (params) => deps.providers.refreshQuota(params.profileId),
    "providers.saveProfile": (params) => deps.providers.saveProfile(params.profile),
    "providers.removeProfile": (params) => deps.providers.removeProfile(params.profileId),

    "preferences.get": () => deps.projects.getPreferences(),
    "preferences.update": (params) => deps.projects.updatePreferences(params),

    "teams.create": (params) => deps.teams.create(params),
    "teams.approvePlan": (params) => deps.teams.approvePlan(params),
    "teams.rejectPlan": (params) => deps.teams.rejectPlan(params),
    "teams.assign": (params) => deps.teams.assign(params),
    "teams.retryTask": (params) => deps.teams.retryTask(params),
    "teams.skipTask": (params) => deps.teams.skipTask(params),
    "teams.post": (params) => deps.teams.post(params),
    "teams.finish": (params) => deps.teams.finish(params),
    "teams.feedback": (params) => deps.teams.feedback(params),
    "teams.cancel": (params) => deps.teams.cancel(params),

    "terminals.open": (params) => deps.terminals.open(params),
    "terminals.input": (params) => deps.terminals.input(params),
    "terminals.resize": (params) => deps.terminals.resize(params),
    "terminals.close": (params) => deps.terminals.close(params),

    "devices.createPairingCode": (_params, caller) => {
      if (caller.deviceId !== null) {
        throw new ConflictError("Only the host session can create pairing codes");
      }
      return deps.auth.createPairingCode();
    },
    "devices.list": () => deps.auth.listDevices(),
    "devices.revoke": (params, caller) => {
      if (caller.deviceId !== null && caller.deviceId !== params.deviceId) {
        throw new ConflictError("A paired device can only revoke itself");
      }
      return deps.auth.revokeDevice(params.deviceId);
    },
    "devices.updatePermissions": (params, caller) => {
      if (caller.deviceId !== null) {
        throw new ConflictError("Only the host session can update device permissions");
      }
      return deps.auth.updateDevicePermissions(params.deviceId, params.permissions);
    },

    "workflows.list": () => deps.workflows.list({}),
    "workflows.save": (params) => deps.workflows.save(params),
    "workflows.delete": (params) => deps.workflows.remove(params),
    "workflows.start": (params) => deps.workflows.start(params),
    "workflows.resume": (params) => deps.workflows.resume(params),
    "workflows.cancel": (params) => deps.workflows.cancel(params),
    "humanQueue.answer": (params) => deps.workflows.answerQuestion(params),

    "schedules.list": () => deps.schedules.list({}),
    "schedules.save": (params) => deps.schedules.save(params),
    "schedules.delete": (params) => deps.schedules.remove(params),
    "schedules.runNow": (params) => deps.schedules.runNow(params),
    "schedules.deliveries": (params) => deps.schedules.deliveries(params),

    "usage.history": (params) => deps.usage.getHistory(params),
    "usage.summary": (params) => deps.usageSummary.summary(params),
    "usage.rescan": () => deps.usageSummary.rescan(),

    "backends.list": (params) => deps.backends.list(params),
    "backends.save": (params, caller) => {
      requireThisComputer(caller);
      return deps.backends.save(params);
    },
    "backends.remove": (params, caller) => {
      requireThisComputer(caller);
      return deps.backends.remove(params);
    },
    "backends.clone": (params, caller) => {
      requireThisComputer(caller);
      return deps.backends.clone(params);
    },
    "backends.test": (params) => deps.backends.test(params),
    "backends.reveal": (params, caller) => {
      if (caller.deviceId !== null) {
        throw new ConflictError("Only this computer can reveal a backend token");
      }
      return deps.backends.reveal(params);
    },
    "backends.useEverywhere": (params, caller) => {
      requireThisComputer(caller);
      return deps.backends.useEverywhere(params);
    },
    "backends.signIn": (params, caller) => {
      requireThisComputer(caller);
      return deps.backends.signIn(params);
    },
    "backends.importSwitchboard": (params, caller) => {
      requireThisComputer(caller);
      return deps.backends.importSwitchboard(params);
    },

    "timers.list": (params) => deps.timers.list(params),
    "timers.create": (params) => deps.timers.create(params),
    "timers.sendNow": (params) => deps.timers.sendNow(params),
    "timers.retry": (params) => deps.timers.retry(params),
    "timers.cancel": (params) => deps.timers.cancel(params),
    "timers.cancelAll": (params) => deps.timers.cancelAll(params),
    "timers.targets": (params) => deps.timers.targets(params),
    "timers.focusTarget": (params) => deps.timers.focusTarget(params),

    "councils.start": (params) => deps.councils.start(toCreateCouncilInput(params)),
    "councils.list": (params) => ({ councils: deps.councils.list(params.projectId) }),
    "councils.get": (params) => {
      const council = deps.councils.get(params.councilId);
      if (council === null) throw new NotFoundError("Council", params.councilId);
      return { council };
    },
    // Returns once the round has started: a council outlasts a client's request timeout.
    "councils.followUp": (params) => deps.councils.startFollowUp(params.councilId, params.question),
    "councils.cancel": (params) => deps.councils.cancel(params.councilId),

    "playbook.get": () => deps.playbook.snapshot(),
    "playbook.save": (params) => deps.playbook.save(params),
    "playbook.decide": (params) => deps.playbook.decide(params),
    "playbook.reflect": (params) => deps.playbook.reflect(params.runId),

    "orchestration.topology": () => deps.orchestration.getTopologySnapshot(),
    "orchestration.scorecard": (params) => ({
      entries: deps.orchestration.computeModelScorecard(params),
    }),

    "maintenance.diagnostics": () => deps.maintenance.diagnostics(),
    "maintenance.reclaim": (params) => deps.maintenance.reclaim(params),
    "maintenance.stopChild": (params) => deps.maintenance.stopChild(params),
  };

  return {
    async dispatch(
      method: string,
      params: unknown,
      caller: RpcCallerContext = HOST_CALLER,
    ): Promise<unknown> {
      if (!isRpcMethod(method)) {
        throw new NotFoundError("RPC method", method);
      }
      const parsed = RpcMethods[method].params.safeParse(params);
      if (!parsed.success) {
        throw new ValidationError(formatZodError(parsed.error), { cause: parsed.error });
      }
      const handler = handlers[method] as (
        input: unknown,
        context: RpcCallerContext,
      ) => Promise<unknown> | unknown;
      return await handler(parsed.data, caller);
    },
  };
}

export function toWireError(error: unknown): WireError {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message };
  }
  return { code: "internal", message: "Internal server error" };
}

function toCreateCouncilInput(params: CouncilStartParams): CreateCouncilInput {
  return {
    question: params.question,
    context: params.context,
    projectId: params.projectId,
    groupId: params.groupId,
    format: params.format,
    maxVerificationRounds: params.maxVerificationRounds,
    voices: params.voices,
    chair: params.chair,
    thinker: params.thinker,
    verifier: params.verifier,
  };
}

/**
 * Backend changes handle the owner's tokens and rewrite other tools' settings files on this
 * computer, so a paired device may list and test backends but never change them.
 */
function requireHostSession(caller: RpcCallerContext): void {
  if (caller.deviceId !== null) {
    throw new ConflictError("Only the host session can browse folders");
  }
}

function requireThisComputer(caller: RpcCallerContext): void {
  if (caller.deviceId !== null) {
    throw new ConflictError("Only this computer can change backends");
  }
}

function isRpcMethod(method: string): method is RpcMethod {
  return Object.hasOwn(RpcMethods, method);
}

function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
}
