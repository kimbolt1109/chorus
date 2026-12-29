import {
  ConflictError,
  DEFAULT_PREFERENCES,
  NotFoundError,
  PreferencesSchema,
  ProjectSchema,
  ValidationError,
  isReadOnlyTeamRole,
  type AutomationEvent,
  type Preferences,
  type Project,
  type RpcParams,
  type RpcResult,
  type ShellEvent,
  type ThreadEvent,
  type ThreadStatus,
} from "@chorus/core";

import type { RpcCallerContext } from "@/domain/auth/authPort.js";
import type { Store, StreamKey } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";

import type { ProjectServicePort, WorkspaceFilesPort } from "./projectPorts.js";

export const PREFERENCES_KEY = "preferences";
const ACTIVE_THREAD_STATUSES: ReadonlySet<ThreadStatus> = new Set([
  "starting",
  "running",
  "waiting",
]);

export interface ProjectServiceDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  files: WorkspaceFilesPort;
  clock?: () => string;
  newId?: () => string;
  /** Sends a stream's snapshot again to everybody who follows it. */
  refreshStream?: (stream: StreamKey) => void;
}

/** Manages registered workspace projects, workspace file lookups, and user preferences. */
export class ProjectService implements ProjectServicePort {
  private readonly store: Store;
  private readonly unitOfWork: UnitOfWork;
  private readonly files: WorkspaceFilesPort;
  private readonly clock: () => string;
  private readonly newId: () => string;
  private readonly refreshStream: (stream: StreamKey) => void;

  constructor(deps: ProjectServiceDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.files = deps.files;
    this.clock = deps.clock ?? (() => new Date().toISOString());
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    this.refreshStream = deps.refreshStream ?? (() => undefined);
  }

  async addProject(params: RpcParams<"projects.add">): Promise<Project> {
    const normalizedPath = normalizeProjectPath(params.path);
    if (normalizedPath === "") {
      throw new ValidationError("Project path must not be empty");
    }
    const exists = await this.files.directoryExists(normalizedPath);
    if (!exists) {
      throw new ValidationError(`Directory does not exist: "${normalizedPath}"`);
    }

    const canonical = canonicalPathKey(normalizedPath);
    const derivedName = params.name?.trim() || basenameOf(normalizedPath);
    if (derivedName === "") {
      throw new ValidationError("Project name must not be empty");
    }

    return this.unitOfWork.run((tx) => {
      const duplicate = tx
        .listProjects()
        .find((existing) => canonicalPathKey(existing.path) === canonical);
      if (duplicate !== undefined) {
        throw new ConflictError(`Project "${duplicate.name}" is already registered at that path`);
      }

      const now = this.clock();
      const project = ProjectSchema.parse({
        id: this.newId(),
        name: derivedName,
        path: normalizedPath,
        checkCommand: null,
        defaultModel: null,
        defaultMode: (tx.getValue(PREFERENCES_KEY, PreferencesSchema) ?? DEFAULT_PREFERENCES)
          .defaultMode,
        createdAt: now,
        updatedAt: now,
      });
      const event: ShellEvent = { type: "project.upserted", project };
      tx.putProject(project);
      tx.appendEvent("shell", event);
      return project;
    });
  }

  updateProject(params: RpcParams<"projects.update">): Project {
    return this.unitOfWork.run((tx) => {
      const existing = tx.getProject(params.projectId);
      if (existing === null) throw new NotFoundError("Project", params.projectId);

      const { patch } = params;
      if (patch.name !== undefined && patch.name.trim() === "") {
        throw new ValidationError("Project name must not be empty");
      }

      const updated = ProjectSchema.parse({
        ...existing,
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.checkCommand !== undefined ? { checkCommand: patch.checkCommand } : {}),
        ...(patch.defaultModel !== undefined ? { defaultModel: patch.defaultModel } : {}),
        ...(patch.defaultMode !== undefined ? { defaultMode: patch.defaultMode } : {}),
        updatedAt: this.clock(),
      });
      const event: ShellEvent = { type: "project.upserted", project: updated };
      tx.putProject(updated);
      tx.appendEvent("shell", event);
      return updated;
    });
  }

  removeProject(params: RpcParams<"projects.remove">): { ok: true } {
    this.unitOfWork.run((tx) => {
      const existing = tx.getProject(params.projectId);
      if (existing === null) throw new NotFoundError("Project", params.projectId);

      // Scratch threads store "" in the project index column, so they can never be listed here;
      // the filter states that a project removal must not delete them.
      const threads = tx
        .listThreads({ projectId: params.projectId, includeArchived: true })
        .filter((thread) => !thread.scratch);
      const activeThread = threads.find((thread) => ACTIVE_THREAD_STATUSES.has(thread.status));
      if (activeThread !== undefined) {
        throw new ConflictError(
          `Cannot remove project "${existing.name}" while thread "${activeThread.id}" is ${activeThread.status}`,
        );
      }

      const activeTeams = tx.listTeamRuns({ projectId: params.projectId, activeOnly: true });
      if (activeTeams.length > 0) {
        throw new ConflictError(
          `Cannot remove project "${existing.name}" while a team run is active`,
        );
      }

      const workflows = tx
        .listWorkflows()
        .filter((workflow) => workflow.projectId === params.projectId);
      for (const workflow of workflows) {
        const activeRuns = tx.listWorkflowRuns({ workflowId: workflow.id, activeOnly: true });
        if (activeRuns.length > 0) {
          throw new ConflictError(
            `Cannot remove project "${existing.name}" while workflow "${workflow.name}" has an active run`,
          );
        }
      }

      const schedules = tx
        .listScheduledTasks()
        .filter((task) => task.projectId === params.projectId);

      for (const workflow of workflows) {
        tx.deleteWorkflow(workflow.id);
        const removed: AutomationEvent = { type: "workflow.removed", workflowId: workflow.id };
        tx.appendEvent("automation", removed);
      }

      for (const task of schedules) {
        tx.deleteScheduledTask(task.id);
        const removed: AutomationEvent = { type: "schedule.removed", taskId: task.id };
        tx.appendEvent("automation", removed);
      }

      for (const thread of threads) {
        tx.deleteThread(thread.id);
        const threadRemoved: ThreadEvent = { type: "thread.removed", threadId: thread.id };
        tx.appendEvent(`thread:${thread.id}`, threadRemoved);
        if (!thread.archived) {
          const shellRemoved: ShellEvent = { type: "thread.removed", threadId: thread.id };
          tx.appendEvent("shell", shellRemoved);
        }
      }

      tx.deleteProject(params.projectId);
      const event: ShellEvent = { type: "project.removed", projectId: params.projectId };
      tx.appendEvent("shell", event);
    });
    return { ok: true };
  }

  listProjects(): Project[] {
    return this.store.listProjects();
  }

  /**
   * The directory a workspace command runs in: a scratch thread's own directory, a thread's worktree,
   * or the project checkout. `projectId` may be null when the caller only knows the thread.
   */
  resolveCwd(projectId: string | null, threadId?: string): string {
    if (threadId !== undefined) {
      const thread = this.store.getThread(threadId);
      if (thread === null) throw new NotFoundError("Thread", threadId);
      if (thread.scratch) {
        if (thread.scratchDir === null) {
          throw new ConflictError("The scratch thread has no directory");
        }
        return thread.scratchDir;
      }
      if (projectId !== null && thread.projectId !== projectId) {
        throw new ConflictError("Thread does not belong to the requested project");
      }
      if (thread.projectId === null) {
        throw new ConflictError("Thread does not belong to a project");
      }
      const project = this.store.getProject(thread.projectId);
      if (project === null) throw new NotFoundError("Project", thread.projectId);
      return thread.worktree !== null ? thread.worktree.path : project.path;
    }

    if (projectId === null) {
      throw new ValidationError("Provide a project or a thread");
    }
    const project = this.store.getProject(projectId);
    if (project === null) throw new NotFoundError("Project", projectId);
    return project.path;
  }

  async searchFiles(params: RpcParams<"files.search">): Promise<RpcResult<"files.search">> {
    const cwd = this.resolveCwd(params.projectId, params.threadId);
    return this.files.searchFiles(cwd, params.query, params.limit);
  }

  async readFile(params: RpcParams<"files.read">): Promise<RpcResult<"files.read">> {
    const cwd = this.resolveCwd(params.projectId, params.threadId);
    return this.files.readFile(cwd, params.path);
  }

  async writeFile(
    params: RpcParams<"files.write">,
    caller: RpcCallerContext,
  ): Promise<RpcResult<"files.write">> {
    if (!caller.permissions.filesystemWrite) {
      throw new ConflictError("This paired device does not have filesystem:write permission");
    }
    if (params.threadId !== undefined) {
      const thread = this.store.getThread(params.threadId);
      if (thread !== null && isReadOnlyTeamRole(thread.team?.role)) {
        throw new ConflictError("Read-only reviewer and judge threads cannot edit workspace files");
      }
    }
    const cwd = this.resolveCwd(params.projectId, params.threadId);
    const { mtimeMs } = await this.files.writeFile(
      cwd,
      params.path,
      params.text,
      params.expectedMtimeMs === undefined
        ? undefined
        : { expectedMtimeMs: params.expectedMtimeMs },
    );
    return { ok: true, mtimeMs };
  }

  getPreferences(): Preferences {
    return this.store.getValue(PREFERENCES_KEY, PreferencesSchema) ?? cloneDefaultPreferences();
  }

  previewPreferencesUpdate(params: RpcParams<"preferences.update">): {
    previous: Preferences;
    next: Preferences;
  } {
    const previous = this.getPreferences();
    return { previous, next: mergePreferencesPatch(previous, params.patch) };
  }

  updatePreferences(params: RpcParams<"preferences.update">): Preferences {
    const updated = this.unitOfWork.run((tx) => {
      const current = tx.getValue(PREFERENCES_KEY, PreferencesSchema) ?? cloneDefaultPreferences();
      const next = mergePreferencesPatch(current, params.patch);
      tx.setValue(PREFERENCES_KEY, next);
      return next;
    });
    this.refreshStream("preferences");
    return updated;
  }
}

function mergePreferencesPatch(
  current: Preferences,
  patch: RpcParams<"preferences.update">["patch"],
): Preferences {
  const merged: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) merged[key] = value;
  }
  const parsed = PreferencesSchema.safeParse(merged);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new ValidationError(`Invalid preferences: ${message}`);
  }
  return parsed.data;
}

function cloneDefaultPreferences(): Preferences {
  return {
    ...DEFAULT_PREFERENCES,
    remote: { ...DEFAULT_PREFERENCES.remote },
  };
}

function normalizeProjectPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  if (/^[a-zA-Z]:[\\/]+$/.test(trimmed)) return `${trimmed.slice(0, 2)}${trimmed[2]}`;
  if (/^[\\/]+$/.test(trimmed)) return trimmed[0] ?? "/";
  return trimmed.replace(/[\\/]+$/, "");
}

function canonicalPathKey(filePath: string): string {
  const normalized = normalizeProjectPath(filePath).replace(/\\/g, "/");
  return /^[a-zA-Z]:/.test(normalized) ? normalized.toLowerCase() : normalized;
}

function basenameOf(filePath: string): string {
  const segments = filePath.split(/[\\/]+/).filter((part) => part !== "");
  return segments.at(-1) ?? filePath;
}
