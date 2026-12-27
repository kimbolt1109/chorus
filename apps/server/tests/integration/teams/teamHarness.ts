import {
  ProviderCapabilitiesSchema,
  ProviderEntrySchema,
  ProviderProfileSchema,
  type McpServerSpec,
  type ModelRef,
  type Project,
  type ProviderEntry,
  type TeamOptions,
  type TeamRun,
  type TeamTask,
  type Thread,
  type TurnInput,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { MemoryProbe } from "@/domain/teams/memoryCap.js";
import { TeamBridge } from "@/domain/teams/teamBridge.js";
import type {
  CheckCommandRunner,
  HandoffRecorderPort,
  LessonGuidePort,
} from "@/domain/teams/teamPorts.js";
import { TeamService } from "@/domain/teams/teamService.js";
import type {
  CreateTeamThreadOptions,
  TeamTurnOptions,
  TeamTurnOutcome,
  ThreadServicePort,
} from "@/domain/threads/threadPorts.js";
import { FolderRestores } from "@/domain/threads/folderRestores.js";
import { aProject, aThread } from "@tests/support/entities.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  type TempRepo,
} from "@tests/support/gitRepo.js";
import { createStreamRig, type StreamRig } from "@tests/support/streams.js";

/**
 * Real git worktree, commit and merge calls dominate a run. A full solo DAG takes 5 s on an idle
 * machine, 22 s on a saturated one, and passed 45 s with several test suites beside it.
 */
export const WAIT_TIMEOUT_MS = 150_000;

export interface RecordedTurn {
  thread: Thread;
  prompt: string;
  turnIndex: number;
  mcpServers: McpServerSpec[] | undefined;
  mcpToken: string | null;
  /** Whether the turn asked for a session that runs no hooks. */
  disableHooks: boolean;
}

export type TurnScript = (
  turn: RecordedTurn,
) => Promise<string | TeamTurnOutcome> | string | TeamTurnOutcome;

export const CLAUDE_REF: ModelRef = { profileId: "claude-main", model: "opus" };
export const CODEX_REF: ModelRef = { profileId: "codex-main", model: "gpt-5" };
export const AGY_REF: ModelRef = { profileId: "agy-main", model: "gemini-pro" };

export function makeProviderEntry(
  id: string,
  kind: "claude" | "codex" | "acp",
  options: { maxConcurrentSessions?: number; enabled?: boolean } = {},
): ProviderEntry {
  return ProviderEntrySchema.parse({
    profile: ProviderProfileSchema.parse({
      id,
      kind,
      label: id,
      binaryPath: null,
      enabled: options.enabled ?? true,
      maxConcurrentSessions: options.maxConcurrentSessions ?? 2,
    }),
    capabilities: ProviderCapabilitiesSchema.parse({
      permissionModes: ["plan", "ask", "edits", "auto", "full"],
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: false,
      supportsSteer: false,
      supportsModelSwitch: true,
      supportsModeSwitch: true,
      supportsApprovals: true,
      supportsQuestions: true,
      supportsSystemPromptAppend: true,
      supportsMcpInjection: true,
      supportsImages: true,
      streamsCommandOutput: true,
      hasBackgroundWork: false,
      reportsQuota: false,
    }),
    status: null,
    quota: null,
  });
}

export function defaultTeamOptions(overrides: Partial<TeamOptions> = {}): TeamOptions {
  return {
    conductor: CLAUDE_REF,
    routing: {
      easy: [CLAUDE_REF, CODEX_REF, AGY_REF],
      medium: [CLAUDE_REF, CODEX_REF, AGY_REF],
      hard: [CLAUDE_REF, CODEX_REF, AGY_REF],
      hardest: [CLAUDE_REF, CODEX_REF, AGY_REF],
      reviewers: [CODEX_REF, AGY_REF, CLAUDE_REF],
      judges: [AGY_REF, CLAUDE_REF, CODEX_REF],
    },
    maxParallel: 4,
    reviewersPerTask: 2,
    maxReviewRounds: 3,
    passScore: 80,
    requirePlanApproval: true,
    requireFinalApproval: true,
    checkCommand: null,
    usageCutoffPercent: 90,
    ...overrides,
  };
}

export function fencedBlock(tag: string, value: unknown): string {
  return `\`\`\`${tag}\n${JSON.stringify(value, null, 2)}\n\`\`\``;
}

export interface TeamTestHarness {
  repo: TempRepo;
  project: Project;
  worktreesDir: string;
  git: WorkspaceGit;
  rig: StreamRig;
  bridge: TeamBridge;
  service: TeamService;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  turns: RecordedTurn[];
  createdThreads: Thread[];
  closedThreads: string[];
  restedThreads: string[];
  /** Titles of the threads that hold a session although no turn of theirs is running. */
  idleSessions(): string[];
  /** Threads whose running turn takes a message; what each was sent is in `steered`. */
  steerable: Set<string>;
  steered: Array<{ threadId: string; text: string }>;
  waitForRun(
    runId: string,
    predicate: (run: TeamRun) => boolean,
    timeoutMs?: number,
  ): Promise<TeamRun>;
  waitForTask(
    runId: string,
    taskId: string,
    predicate: (task: TeamTask) => boolean,
    timeoutMs?: number,
  ): Promise<TeamTask>;
  rebuildService(
    nextScript: TurnScript,
    options?: { checkRunner?: CheckCommandRunner },
  ): TeamService;
}

export interface CreateHarnessOptions {
  script: TurnScript;
  entries?: ProviderEntry[];
  checkCommand?: string | null;
  checkRunner?: CheckCommandRunner;
  bridgeBaseUrl?: string | null;
  projectDefaultMode?: Project["defaultMode"];
  handoffs?: HandoffRecorderPort;
  memory?: MemoryProbe;
  /** What resting quiet sessions does; omitted, there are none. */
  restQuietSessions?: ThreadServicePort["restQuietSessions"];
  /** The wait before a failed turn is tried again; omitted, the test does not wait. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** What the team takes the time for; omitted, it is the real one. */
  clock?: () => string;
  /** Builds the playbook on the harness's own store and providers. */
  lessons?: (rig: StreamRig, providers: ProviderRegistryPort) => LessonGuidePort;
}

const activeServices = new Set<TeamService>();

export async function cleanupTeamHarnesses(): Promise<void> {
  const list = [...activeServices];
  activeServices.clear();
  await Promise.all(list.map((svc) => svc.shutdown().catch(() => undefined)));
}

export function createTeamHarness(options: CreateHarnessOptions): TeamTestHarness {
  const repo = createRepo();
  const worktreesDir = createTempDir("chorus team wt ");
  const git = createWorkspaceForTests({ worktreesDir });
  const restores = new FolderRestores(git);
  const entries = options.entries ?? [
    makeProviderEntry("claude-main", "claude", { maxConcurrentSessions: 2 }),
    makeProviderEntry("codex-main", "codex", { maxConcurrentSessions: 2 }),
    makeProviderEntry("agy-main", "acp", { maxConcurrentSessions: 2 }),
  ];
  const rig = createStreamRig({ providers: () => entries });
  const project = aProject({
    id: "project-1",
    name: "Chorus Demo",
    path: repo.dir,
    checkCommand: options.checkCommand ?? null,
    defaultMode: options.projectDefaultMode ?? "full",
  });
  rig.unitOfWork.run((tx) => {
    tx.putProject(project);
  });

  const providers: ProviderRegistryPort = {
    listEntries: () => entries,
    getEntry: (id) => entries.find((e) => e.profile.id === id) ?? null,
    getAdapter: () => {
      throw new Error("unused");
    },
    probe: async (id) => entries.find((e) => e.profile.id === id)!,
    refreshQuota: async (id) => entries.find((e) => e.profile.id === id)!,
    saveProfile: async () => entries[0]!,
    removeProfile: async () => ({ ok: true }),
    recordLiveQuota: () => undefined,
    noteTurnSettled: () => undefined,
    startPolling: () => undefined,
    close: async () => undefined,
  };

  const turns: RecordedTurn[] = [];
  const createdThreads: Thread[] = [];
  const closedThreads: string[] = [];
  const restedThreads: string[] = [];
  const liveSessions = new Set<string>();
  const turnsRunning = new Set<string>();
  const steerable = new Set<string>();
  const steered: Array<{ threadId: string; text: string }> = [];
  const turnCounts = new Map<string, number>();

  const buildThreads = (script: TurnScript): ThreadServicePort =>
    ({
      createTeamThread(opts: CreateTeamThreadOptions): Thread {
        const thread = aThread({
          id: `th-${createdThreads.length + 1}`,
          projectId: opts.projectId,
          profileId: opts.profileId,
          model: opts.model,
          mode: opts.mode,
          title: opts.title,
          worktree: opts.worktree,
          team: opts.team,
        });
        createdThreads.push(thread);
        rig.unitOfWork.run((tx) => {
          tx.putThread(thread);
        });
        return thread;
      },
      async runTeamTurn(
        threadId: string,
        input: TurnInput,
        turnOpts?: TeamTurnOptions,
      ): Promise<TeamTurnOutcome> {
        const thread = rig.store.getThread(threadId);
        if (thread === null) throw new Error(`Unknown thread ${threadId}`);
        if (thread.worktree !== null) await restores.untilDone(thread.worktree.path);
        const turnIndex = (turnCounts.get(threadId) ?? 0) + 1;
        turnCounts.set(threadId, turnIndex);
        const recorded: RecordedTurn = {
          thread,
          prompt: input.text,
          turnIndex,
          mcpServers: turnOpts?.mcpServers,
          mcpToken: extractMcpToken(turnOpts?.mcpServers),
          disableHooks: turnOpts?.disableHooks === true,
        };
        turns.push(recorded);
        liveSessions.add(threadId);
        turnsRunning.add(threadId);
        const reply = await Promise.resolve(script(recorded)).finally(() =>
          turnsRunning.delete(threadId),
        );
        if (typeof reply === "string") {
          return {
            runId: `tr-${turns.length}`,
            status: "completed",
            finalText: reply,
            failure: null,
            tokens: null,
          };
        }
        return reply;
      },
      async interrupt(): Promise<{ ok: true }> {
        return { ok: true };
      },
      async steerTeamTurn(threadId: string, input: TurnInput): Promise<boolean> {
        if (!steerable.has(threadId)) return false;
        steered.push({ threadId, text: input.text });
        return true;
      },
      async closeThreadSession(threadId: string): Promise<void> {
        closedThreads.push(threadId);
        liveSessions.delete(threadId);
      },
      async restThreadSession(threadId: string): Promise<boolean> {
        restedThreads.push(threadId);
        return liveSessions.delete(threadId);
      },
      restQuietSessions: options.restQuietSessions ?? (() => Promise.resolve([])),
      listActiveSessions: () =>
        [...liveSessions].map((id) => ({ id, label: id, profileId: "claude-main" })),
    }) as unknown as ThreadServicePort;

  const defaultCheckRunner: CheckCommandRunner = options.checkRunner ?? {
    run: async (_cwd, command) => ({ command, passed: true, exitCode: 0, tail: "ok" }),
  };

  const bridge = new TeamBridge({ store: rig.store, unitOfWork: rig.unitOfWork });
  const threads = buildThreads(options.script);
  const bridgeUrl =
    options.bridgeBaseUrl === undefined ? "http://127.0.0.1:4317" : options.bridgeBaseUrl;

  const lessons = options.lessons?.(rig, providers);
  const makeService = (svcThreads: ThreadServicePort, checkRunner: CheckCommandRunner) => {
    const svc = new TeamService({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      threads: svcThreads,
      providers,
      git,
      checkRunner,
      bridge,
      worktreesDir,
      restores,
      bridgeBaseUrl: () => bridgeUrl,
      handoffs: options.handoffs,
      memory: options.memory,
      sleep: options.sleep ?? (async () => undefined),
      clock: options.clock,
      lessons,
    });
    activeServices.add(svc);
    return svc;
  };

  const service = makeService(threads, defaultCheckRunner);

  const waitForRun = (
    runId: string,
    predicate: (run: TeamRun) => boolean,
    timeoutMs = WAIT_TIMEOUT_MS,
  ): Promise<TeamRun> => {
    const existing = rig.store.getTeamRun(runId);
    if (existing !== null && predicate(existing)) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        unsub();
        const latest = rig.store.getTeamRun(runId);
        reject(
          new Error(
            `Timed out waiting for run ${runId} (last status=${latest?.status ?? "missing"}, failure=${latest?.failure?.message ?? "none"})`,
          ),
        );
      }, timeoutMs);
      const unsub = rig.hub.subscribe(`team:${runId}`, null, {
        send: () => {
          if (settled) return;
          const current = rig.store.getTeamRun(runId);
          if (current !== null && predicate(current)) {
            settled = true;
            clearTimeout(timer);
            unsub();
            resolve(current);
          }
        },
      });
    });
  };

  const waitForTask = (
    runId: string,
    taskId: string,
    predicate: (task: TeamTask) => boolean,
    timeoutMs = WAIT_TIMEOUT_MS,
  ): Promise<TeamTask> => {
    const existing = rig.store.listTeamTasks(runId).find((t) => t.id === taskId);
    if (existing !== undefined && predicate(existing)) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        unsub();
        const latest = rig.store.listTeamTasks(runId).find((t) => t.id === taskId);
        reject(
          new Error(
            `Timed out waiting for task ${taskId} (last status=${latest?.status ?? "missing"}, escalation=${latest?.escalation ?? "none"})`,
          ),
        );
      }, timeoutMs);
      const unsub = rig.hub.subscribe(`team:${runId}`, null, {
        send: () => {
          if (settled) return;
          const current = rig.store.listTeamTasks(runId).find((t) => t.id === taskId);
          if (current !== undefined && predicate(current)) {
            settled = true;
            clearTimeout(timer);
            unsub();
            resolve(current);
          }
        },
      });
    });
  };

  return {
    repo,
    project,
    worktreesDir,
    git,
    rig,
    bridge,
    service,
    threads,
    providers,
    turns,
    createdThreads,
    closedThreads,
    restedThreads,
    idleSessions: () =>
      createdThreads
        .filter(({ id }) => liveSessions.has(id) && !turnsRunning.has(id))
        .map(({ title }) => title),
    steerable,
    steered,
    waitForRun,
    waitForTask,
    rebuildService: (nextScript, opts) =>
      makeService(buildThreads(nextScript), opts?.checkRunner ?? defaultCheckRunner),
  };
}

function extractMcpToken(specs: McpServerSpec[] | undefined): string | null {
  const first = specs?.[0];
  if (first === undefined || first.transport !== "http") return null;
  const match = /\/mcp\/team\/([0-9a-f]+)$/.exec(first.url);
  return match?.[1] ?? null;
}
