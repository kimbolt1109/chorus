import type {
  OpenSessionOptions,
  ProviderAdapter,
  ProviderProfile,
  ThreadEvent,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import { ProjectService } from "@/domain/projects/projectService.js";
import type { AdapterFactory } from "@/domain/providers/providerPorts.js";
import { ProviderRegistry } from "@/domain/providers/providerRegistry.js";
import { LiveOutputHub } from "@/domain/streams/liveOutput.js";
import { readSnapshot } from "@/domain/streams/snapshots.js";
import { StreamHub } from "@/domain/streams/streamHub.js";
import { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { FolderRestores } from "@/domain/threads/folderRestores.js";
import { ThreadService } from "@/domain/threads/threadService.js";
import { createWorkspaceFiles } from "@/infrastructure/files/workspaceFiles.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import {
  createReplayAdapter,
  type ReplayAdapterOptions,
} from "@/infrastructure/providers/replay/replayAdapter.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createStepClock } from "@tests/support/backends.js";
import { createTempDir, createWorkspaceForTests } from "@tests/support/gitRepo.js";
import { recordingLogger, type LogEntry } from "@tests/support/loggers.js";
import { RecordingSink } from "@tests/support/streams.js";

export interface ThreadTestRigOptions {
  replay?: ReplayAdapterOptions;
  adapterFactory?: (profile: ProviderProfile, defaultReplay: ProviderAdapter) => ProviderAdapter;
  git?: WorkspaceGit;
  /** Overrides the step clock, so a test can move time forward between phases. */
  clock?: () => string;
  isMemoryShort?: () => boolean;
  /** Overrides the in-memory store. The rig closes it. */
  store?: Store;
}

export interface ThreadTestRig {
  store: Store;
  hub: StreamHub;
  unitOfWork: UnitOfWork;
  liveOutput: LiveOutputHub;
  providers: ProviderRegistry;
  projects: ProjectService;
  threads: ThreadService;
  git: WorkspaceGit;
  worktreesDir: string;
  logs: LogEntry[];
  openCalls: Array<{ profileId: string; options: OpenSessionOptions }>;
  waitFor(check: () => boolean, timeoutMs?: number): Promise<void>;
  threadEvents(sink: RecordingSink): ThreadEvent[];
  close(): Promise<void>;
}

/** Full Wave 3 Stream A server graph over real SQLite :memory:, StreamHub, LiveOutputHub, Replay, and Git. */
export function createThreadTestRig(options: ThreadTestRigOptions = {}): ThreadTestRig {
  const clock = options.clock ?? createStepClock();
  let idSeq = 0;
  const newId = (): string => `id-${(idSeq += 1)}`;
  const { logger, entries: logs } = recordingLogger();

  const store = options.store ?? openSqliteStore({ path: ":memory:", clock });
  const liveOutput = new LiveOutputHub();
  const git = options.git ?? createWorkspaceForTests();
  const worktreesDir = createTempDir("chorus-wt-");
  const openCalls: Array<{ profileId: string; options: OpenSessionOptions }> = [];

  let providersRef: ProviderRegistry | null = null;
  let threadsRef: ThreadService | null = null;
  const hub = new StreamHub({
    store,
    snapshot: (stream) =>
      readSnapshot(store, stream, {
        threadRuns: 10,
        teamMessages: 20,
        providers: () => providersRef?.listEntries() ?? [],
        unsavedNotice: (threadId) => threadsRef?.unsavedNotice(threadId) ?? null,
      }),
    limits: { maxEvents: 512, maxBytes: 2_097_152 },
  });
  const unitOfWork = new UnitOfWork(store, hub);

  const adapterFactory: AdapterFactory = (profile) => {
    const replay = createReplayAdapter(
      { ...profile, kind: "replay" },
      depsStub({ clock, newId: () => `replay-${(idSeq += 1)}` }),
      { stepDelayMs: 0, ...options.replay },
    );
    const adapter =
      options.adapterFactory !== undefined ? options.adapterFactory(profile, replay) : replay;
    return {
      profile: adapter.profile,
      capabilities: () => adapter.capabilities(),
      probe: () => adapter.probe(),
      readQuota: () => adapter.readQuota(),
      open: (openOptions) => {
        openCalls.push({ profileId: profile.id, options: openOptions });
        return adapter.open(openOptions);
      },
    };
  };

  const providers = new ProviderRegistry({ store, unitOfWork, adapterFactory, logger });
  providersRef = providers;

  const projects = new ProjectService({
    store,
    unitOfWork,
    files: createWorkspaceFiles(),
    clock,
    newId,
  });

  const scratchDir = createTempDir("chorus-scratch-");

  const threads = new ThreadService({
    store,
    unitOfWork,
    liveOutput,
    providers,
    projects,
    git,
    restores: new FolderRestores(git),
    worktreesDir,
    scratchDir,
    clock,
    newId,
    logger,
    refreshStream: (stream) => hub.refresh(stream),
    ...(options.isMemoryShort === undefined ? {} : { isMemoryShort: options.isMemoryShort }),
  });

  threadsRef = threads;

  const waitFor = async (check: () => boolean, timeoutMs = 5000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() >= deadline) {
        throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  return {
    store,
    hub,
    unitOfWork,
    liveOutput,
    providers,
    projects,
    threads,
    git,
    worktreesDir,
    logs,
    openCalls,
    waitFor,
    threadEvents: (sink) =>
      sink.frames
        .filter((frame) => frame.kind === "event")
        .map((frame) => frame.event as ThreadEvent),
    close: async () => {
      await threads.shutdown();
      await providers.close();
      liveOutput.shutdown();
      store.close();
    },
  };
}
