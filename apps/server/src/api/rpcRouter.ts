import {
  AppError,
  NotFoundError,
  RpcMethods,
  ValidationError,
  type RpcMethod,
  type RpcResult,
  type WireError,
} from "@chorus/core";
import type { z } from "zod";

import type { AuthServicePort } from "@/domain/auth/authPort.js";
import type {
  ScheduleServicePort,
  WorkflowServicePort,
} from "@/domain/automation/automationPorts.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TeamServicePort } from "@/domain/teams/teamPorts.js";
import type { TerminalServicePort } from "@/domain/terminals/terminalPort.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

export interface RpcRouterDeps {
  projects: ProjectServicePort;
  providers: ProviderRegistryPort;
  threads: ThreadServicePort;
  teams: TeamServicePort;
  terminals: TerminalServicePort;
  auth: AuthServicePort;
  workflows: WorkflowServicePort;
  schedules: ScheduleServicePort;
}

export interface RpcRouter {
  dispatch(method: string, params: unknown): Promise<unknown>;
}

type RpcHandlerMap = {
  [M in RpcMethod]: (
    params: z.output<(typeof RpcMethods)[M]["params"]>,
  ) => Promise<RpcResult<M>> | RpcResult<M>;
};

export function createRpcRouter(deps: RpcRouterDeps): RpcRouter {
  const handlers: RpcHandlerMap = {
    "projects.add": (params) => deps.projects.addProject(params),
    "projects.update": (params) => deps.projects.updateProject(params),
    "projects.remove": (params) => deps.projects.removeProject(params),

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
    "git.commit": (params) => deps.threads.gitCommit(params),
    "git.push": (params) => deps.threads.gitPush(params),
    "git.openPullRequest": (params) => deps.threads.gitOpenPullRequest(params),
    "git.branches": (params) => deps.threads.gitBranches(params),

    "files.search": (params) => deps.projects.searchFiles(params),
    "files.read": (params) => deps.projects.readFile(params),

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

    "devices.createPairingCode": () => deps.auth.createPairingCode(),
    "devices.list": () => deps.auth.listDevices(),
    "devices.revoke": (params) => deps.auth.revokeDevice(params.deviceId),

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
  };

  return {
    async dispatch(method: string, params: unknown): Promise<unknown> {
      if (!isRpcMethod(method)) {
        throw new NotFoundError("RPC method", method);
      }
      const parsed = RpcMethods[method].params.safeParse(params);
      if (!parsed.success) {
        throw new ValidationError(formatZodError(parsed.error), { cause: parsed.error });
      }
      const handler = handlers[method] as (input: unknown) => Promise<unknown> | unknown;
      return await handler(parsed.data);
    },
  };
}

export function toWireError(error: unknown): WireError {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message };
  }
  return { code: "internal", message: "Internal server error" };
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
