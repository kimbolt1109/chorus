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

import type { AttachmentUsesPort } from "@/domain/attachments/attachmentUses.js";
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
import type { McpServerListPort } from "@/domain/mcpHub/mcpHubPorts.js";
import type { OrchestrationService } from "@/domain/orchestration/orchestrationService.js";
import type { PreviewServicePort } from "@/domain/preview/previewPort.js";
import type { ProjectFactsPort } from "@/domain/projectFacts/projectFactsPorts.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TeamServicePort } from "@/domain/teams/teamPorts.js";
import type { PlaybookServicePort } from "@/domain/playbook/playbookPorts.js";
import type { TimerServicePort } from "@/domain/timers/timerServicePort.js";
import type { TerminalServicePort } from "@/domain/terminals/terminalPort.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import type { UsageHistoryPort } from "@/domain/usage/usagePort.js";
import type { UsageSummaryServicePort } from "@/domain/usage/usageSummaryPort.js";

import { hideScheduleSecrets, hideWorkflowSecrets } from "./automationSecrets.js";
import {
  assertMayCall,
  assertMayChange,
  councilOptions,
  limitConverse,
  mayWrite,
  sendOptions,
  type ThreadLookup,
  type UploadCheck,
  withoutTerminals,
} from "./rpcAccess.js";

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
  projectFacts: ProjectFactsPort;
  mcpServers: McpServerListPort;
  folders: FolderServicePort;
  /** Read to decide whether a device without write access may drive a thread. */
  threadLookup: ThreadLookup;
  /** Asked about the attachments such a device sends. */
  uploads: UploadCheck;
  /** Told which attachments are being sent, so none is deleted on the way. */
  attachmentUses: Pick<AttachmentUsesPort, "during" | "sendTo">;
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

    "folders.browse": (params) => deps.folders.browse(params),
    // Only the host gets here, so every search shares one key: a newer one replaces an older one.
    "folders.search": (params) => deps.folders.search(params, "host"),

    "threads.create": (params, caller) =>
      deps.attachmentUses.during(params.message?.attachments ?? [], () =>
        deps.threads.create(params, sendOptions(caller, deps)),
      ),
    "threads.send": (params, caller) =>
      deps.attachmentUses.sendTo(params.threadId, params.attachments, () =>
        deps.threads.send(params, sendOptions(caller, deps, params.composed)),
      ),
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
      const permissions = deps.auth.getDevicePermissions(caller.deviceId);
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
    "preferences.update": (params, caller) => {
      assertMayChange(params.patch, caller);
      return deps.projects.updatePreferences(params);
    },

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
    "teams.resume": (params) => deps.teams.resume(params),

    "terminals.open": (params) => deps.terminals.open(params),
    "terminals.input": (params) => deps.terminals.input(params),
    "terminals.resize": (params) => deps.terminals.resize(params),
    "terminals.close": (params) => deps.terminals.close(params),

    "devices.createPairingCode": (params) => deps.auth.createPairingCode(params.permissions),
    "devices.list": () => deps.auth.listDevices(),
    "devices.access": (_params, caller) => ({ filesystemWrite: mayWrite(caller, deps) }),
    "devices.revoke": (params, caller) => {
      if (caller.deviceId !== null && caller.deviceId !== params.deviceId) {
        throw new ConflictError("A paired device can only revoke itself");
      }
      return deps.auth.revokeDevice(params.deviceId);
    },
    "devices.updatePermissions": (params) =>
      deps.auth.updateDevicePermissions(params.deviceId, params.permissions),

    "workflows.list": (_params, caller) => {
      const workflows = deps.workflows.list({});
      return mayWrite(caller, deps) ? workflows : workflows.map(hideWorkflowSecrets);
    },
    "workflows.save": (params) => deps.workflows.save(params),
    "workflows.delete": (params) => deps.workflows.remove(params),
    "workflows.start": (params) => deps.workflows.start(params),
    "workflows.resume": (params) => deps.workflows.resume(params),
    "workflows.cancel": (params) => deps.workflows.cancel(params),
    "humanQueue.answer": (params) => deps.workflows.answerQuestion(params),

    "schedules.list": (_params, caller) => {
      const schedules = deps.schedules.list({});
      return mayWrite(caller, deps) ? schedules : schedules.map(hideScheduleSecrets);
    },
    "schedules.save": (params) => deps.schedules.save(params),
    "schedules.delete": (params) => deps.schedules.remove(params),
    "schedules.runNow": (params) => deps.schedules.runNow(params),
    "schedules.deliveries": (params) => deps.schedules.deliveries(params),

    "usage.history": (params) => deps.usage.getHistory(params),
    "usage.summary": (params) => deps.usageSummary.summary(params),
    "usage.rescan": () => deps.usageSummary.rescan(),

    "backends.list": (params) => deps.backends.list(params),
    "backends.save": (params) => deps.backends.save(params),
    "backends.remove": (params) => deps.backends.remove(params),
    "backends.clone": (params) => deps.backends.clone(params),
    "backends.test": (params) => deps.backends.test(params),
    "backends.reveal": (params) => deps.backends.reveal(params),
    "backends.useEverywhere": (params) => deps.backends.useEverywhere(params),
    "backends.signIn": (params) => deps.backends.signIn(params),
    "backends.importSwitchboard": (params) => deps.backends.importSwitchboard(params),

    "timers.list": (params) => deps.timers.list(params),
    "timers.create": (params) => deps.timers.create(params),
    "timers.sendNow": (params) => deps.timers.sendNow(params),
    "timers.retry": (params) => deps.timers.retry(params),
    "timers.cancel": (params) => deps.timers.cancel(params),
    "timers.cancelAll": (params) => deps.timers.cancelAll(params),
    "timers.targets": (params) => deps.timers.targets(params),
    "timers.focusTarget": (params) => deps.timers.focusTarget(params),

    "councils.start": (params, caller) =>
      deps.councils.start(toCreateCouncilInput(params), ...councilOptions(caller, deps)),
    "councils.list": (params) => deps.councils.list(params),
    "councils.get": (params) => {
      const council = deps.councils.get(params.councilId);
      if (council === null) throw new NotFoundError("Council", params.councilId);
      return { council };
    },
    // Returns once the round has started: a council outlasts a client's request timeout.
    "councils.followUp": (params, caller) =>
      deps.councils.startFollowUp(
        params.councilId,
        params.question,
        ...councilOptions(caller, deps),
      ),
    "councils.cancel": (params) => deps.councils.cancel(params.councilId),

    "playbook.get": () => deps.playbook.snapshot(),
    "playbook.save": (params) => deps.playbook.save(params),
    "playbook.decide": (params) => deps.playbook.decide(params),
    "playbook.reflect": (params) => deps.playbook.reflect(params.runId),

    "projectFacts.list": (params) => deps.projectFacts.list(params),
    "projectFacts.propose": (params) => deps.projectFacts.propose(params),
    "projectFacts.apply": (params) => deps.projectFacts.apply(params),

    "mcpServers.list": async () => ({ servers: await deps.mcpServers.list() }),

    "orchestration.topology": () => deps.orchestration.getTopologySnapshot(),
    "orchestration.scorecard": (params) => ({
      entries: deps.orchestration.computeModelScorecard(params),
    }),

    "maintenance.diagnostics": (_params, caller) => {
      const diagnostics = deps.maintenance.diagnostics();
      return mayWrite(caller, deps) ? diagnostics : withoutTerminals(diagnostics);
    },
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
      assertMayCall(method, caller, deps);
      const parsed = RpcMethods[method].params.safeParse(params);
      if (!parsed.success) {
        throw new ValidationError(formatZodError(parsed.error), { cause: parsed.error });
      }
      const allowed = limitConverse(method, parsed.data, caller, deps);
      const handler = handlers[method] as (
        input: unknown,
        context: RpcCallerContext,
      ) => Promise<unknown> | unknown;
      return await handler(allowed, caller);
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
