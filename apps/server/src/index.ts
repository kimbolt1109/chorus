import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import type { Server } from "node:http";
import { flushCompileCache } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ConflictError,
  REPLAY_MAX_BYTES,
  REPLAY_MAX_EVENTS,
  TERMINAL_INVITATION_FILE,
  type PerformanceProfile,
  type Preferences,
} from "@chorus/core";

import { createHttpServer, type HttpServerDeps } from "@/api/httpServer.js";
import { createPreviewHttpServer } from "@/api/previewRoutes.js";
import {
  buildPairingUrls,
  getBoundAddress,
  getBridgeBaseUrl,
  RemoteListenerManager,
} from "@/api/remoteListener.js";
import { createRpcRouter, type RpcRouter } from "@/api/rpcRouter.js";
import {
  forgetCompileCacheFolder,
  ignoreProgramsInWorkingFolder,
  loadConfig,
  type Config,
} from "@/config.js";
import { AttachmentUses } from "@/domain/attachments/attachmentUses.js";
import { AuthService } from "@/domain/auth/authService.js";
import { TerminalJoin } from "@/domain/auth/terminalJoin.js";
import { ScheduleService } from "@/domain/automation/scheduleService.js";
import { WebhookPolicy } from "@/domain/automation/webhookPolicy.js";
import { WorkflowService } from "@/domain/automation/workflowService.js";
import type { CommandRunner } from "@/domain/backends/backendPorts.js";
import { BackendService } from "@/domain/backends/backendService.js";
import type { TokenVault } from "@/domain/backends/tokenVault.js";
import { CouncilService } from "@/domain/council/councilService.js";
import { PreferencesCouncilModelResolver } from "@/domain/council/preferencesModelResolver.js";
import { FolderService } from "@/domain/folders/folderService.js";
import { MaintenanceService } from "@/domain/maintenance/maintenanceService.js";
import { OldCheckpoints } from "@/domain/maintenance/oldCheckpoints.js";
import { McpHub } from "@/domain/mcpHub/mcpHub.js";
import type { McpHubPort } from "@/domain/mcpHub/mcpHubPorts.js";
import { PlaybookService } from "@/domain/playbook/playbookService.js";
import { PreviewService } from "@/domain/preview/previewService.js";
import { ProjectFactsService } from "@/domain/projectFacts/projectFactsService.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import { ProjectService } from "@/domain/projects/projectService.js";
import type { AdapterFactory } from "@/domain/providers/providerPorts.js";
import { ProviderRegistry } from "@/domain/providers/providerRegistry.js";
import { turnIdleLimits } from "@/domain/providers/turnIdleGuard.js";
import { LiveOutputHub } from "@/domain/streams/liveOutput.js";
import { readSnapshot } from "@/domain/streams/snapshots.js";
import { StreamHub } from "@/domain/streams/streamHub.js";
import { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { isMemoryShort, type MemoryProbe } from "@/domain/teams/memoryCap.js";
import { TeamBridge } from "@/domain/teams/teamBridge.js";
import { TeamService } from "@/domain/teams/teamService.js";
import { TerminalService } from "@/domain/terminals/terminalService.js";
import { FolderRestores } from "@/domain/threads/folderRestores.js";
import { ThreadService } from "@/domain/threads/threadService.js";
import type {
  MessageDispatcherPort,
  TerminalFocusPort,
  TerminalListerPort,
} from "@/domain/timers/timerModel.js";
import { TimerService } from "@/domain/timers/timerService.js";
import { ExternalUsageScanner } from "@/domain/usage/externalUsageScanner.js";
import { UsageHistoryService } from "@/domain/usage/usageHistoryService.js";
import { ProviderSessionLedger, UsageSummaryService } from "@/domain/usage/usageSummaryService.js";
import { OrchestrationService } from "@/domain/orchestration/orchestrationService.js";
import { OrchestrationHandoffRecorder } from "@/domain/orchestration/teamHandoffRecorder.js";
import { FileAttachmentStore } from "@/infrastructure/attachments/fileAttachmentStore.js";
import { ClaudeAdapter } from "@/infrastructure/backends/claudeBackendAdapter.js";
import { CodexAdapter } from "@/infrastructure/backends/codexBackendAdapter.js";
import { DpapiTokenVault } from "@/infrastructure/backends/dpapiVault.js";
import { StaticEnvConflictDetector } from "@/infrastructure/backends/envConflictDetector.js";
import { HttpEndpointProber } from "@/infrastructure/backends/httpEndpointProber.js";
import { OpenCodeAdapter } from "@/infrastructure/backends/opencodeBackendAdapter.js";
import { QwenAdapter } from "@/infrastructure/backends/qwenBackendAdapter.js";
import { FileSwitchboardSource } from "@/infrastructure/backends/switchboardImport.js";
import { SystemCommandRunner } from "@/infrastructure/backends/systemCommandRunner.js";
import {
  DEFAULT_COUNCIL_TURNS_PER_PROFILE,
  ProfileGatedTurnRunner,
} from "@/infrastructure/council/profileGatedTurnRunner.js";
import { ProviderCouncilTurnRunner } from "@/infrastructure/council/providerCouncilTurnRunner.js";
import { InstructionFiles } from "@/infrastructure/files/instructionFiles.js";
import { InvitationFile } from "@/infrastructure/files/invitationFile.js";
import { createWorkspaceFiles } from "@/infrastructure/files/workspaceFiles.js";
import { createNodeFolderFs } from "@/infrastructure/folders/nodeFolderFs.js";
import { createGitWorkspace } from "@/infrastructure/git/gitWorkspace.js";
import { createLoopbackProxy } from "@/infrastructure/http/loopbackProxy.js";
import { createStaticFileHandler } from "@/infrastructure/http/staticFileHandler.js";
import { McpServerFiles } from "@/infrastructure/mcpHub/mcpServerFiles.js";
import { createMcpChildStarter } from "@/infrastructure/mcpHub/stdioMcpChild.js";
import {
  DataFolderInUseError,
  lockDataFolder,
  type DataFolderLock,
} from "@/infrastructure/persistence/dataFolderLock.js";
import { openSqliteCouncilStore } from "@/infrastructure/persistence/sqliteCouncilStore.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import { UnreadableRows } from "@/infrastructure/persistence/unreadableRows.js";
import { createCheckCommandRunner } from "@/infrastructure/process/checkCommandRunner.js";
import {
  spawnCli,
  type CliProcess,
  type SpawnCliOptions,
} from "@/infrastructure/process/cliProcess.js";
import { createLocalServerScanner } from "@/infrastructure/process/localServerScanner.js";
import { systemMemory } from "@/infrastructure/process/systemMemory.js";
import { setWindowsDirectory } from "@/infrastructure/process/windowsPrograms.js";
import {
  connectShellNotifications,
  type ShellNotificationLink,
  type ShellNotificationLinkOptions,
} from "@/infrastructure/process/shellNotificationLink.js";
import {
  attachShellStdio,
  formatShellOutbound,
  type ShellOutbound,
} from "@/infrastructure/process/shellStdio.js";
import { createAcpAdapter } from "@/infrastructure/providers/acp/acpAdapter.js";
import { createHermesAdapter } from "@/infrastructure/providers/hermes/hermesAdapter.js";
import { createQwenAdapter } from "@/infrastructure/providers/qwen/qwenAdapter.js";
import { createTuiBridgeAdapter } from "@/infrastructure/providers/tui/tuiBridgeAdapter.js";
import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { createCodexAdapter } from "@/infrastructure/providers/codex/codexAdapter.js";
import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { createNodePtySpawner } from "@/infrastructure/terminals/nodePtySpawner.js";
import { CompositeTerminalAdapter } from "@/infrastructure/timers/compositeTerminal.js";
import { resolveOrcaCliPath } from "@/infrastructure/timers/orcaCliPath.js";
import { OrcaTerminalAdapter } from "@/infrastructure/timers/orcaTerminal.js";
import { UniversalTerminalAdapter } from "@/infrastructure/timers/universalTerminal.js";
import { ClaudeCodeUsageReader } from "@/infrastructure/usage/claudeCodeUsageReader.js";
import { ClaudeStatsCacheReader } from "@/infrastructure/usage/claudeStatsCacheReader.js";
import { CodexThreadTotalsReader } from "@/infrastructure/usage/codexThreadTotalsReader.js";
import { CodexUsageReader } from "@/infrastructure/usage/codexUsageReader.js";
import { OpencodeUsageReader } from "@/infrastructure/usage/opencodeUsageReader.js";
import { runGuarded } from "@/lib/guarded.js";
import { logBuffer } from "@/lib/logBuffer.js";
import { configureLogging, getLogger, type Logger } from "@/lib/logger.js";

export interface CreateAppOptions {
  /** Pre-built config; built from the environment when omitted. */
  config?: Config;
  /** Test seam: replaces the per-kind adapter factory. */
  adapterFactory?: AdapterFactory;
  /**
   * Plays every account with the replay provider, trying these scenarios first, so that no agent CLI
   * can start. For the dry run of `scripts/compare-team.mjs`.
   */
  replayScenarios?: ReplayScenario[];
  /** Starts quota polling, initial probes and startup recovery unless set to false (tests). */
  startBackgroundWork?: boolean;
  /** Test seam: shortens the 60-second snooze/auto-settle sweep. */
  lifecycleSweepMs?: number;
  /**
   * The home folder whose `.claude`, `.codex`, `.local/share/opencode` and `.switchboard` the
   * usage readers, the backend adapters and the Switchboard import read. Defaults to the user's
   * home; a test passes a temp folder so it never touches the real one.
   */
  homeDir?: string;
  /** Test seam: replaces running the other tools' commands (`claude --version`), so none start. */
  commandRunner?: CommandRunner;
  /** Test seam: replaces the Windows DPAPI vault that seals backend tokens. */
  tokenVault?: TokenVault;
  /** Test seam: replaces the Orca and Windows-console adapters that timers send through. */
  timerConsoles?: MessageDispatcherPort & TerminalListerPort & TerminalFocusPort;
  /** Test seam: replaces the free-memory source of the team drivers and the early rest. */
  memory?: MemoryProbe;
}

/** What a desktop shell gives the server to talk to it. */
export type ShellAttachment = Pick<ShellNotificationLinkOptions, "shell" | "isWindowFocused">;

export interface ChorusApp {
  readonly server: Server;
  readonly sessionToken: string;
  /**
   * Starts telling a desktop shell when to show a notification (`chorus.notify`) and how many
   * agents are working (`chorus.busy`). It stops when the app closes or the link is closed.
   */
  attachShell(attachment: ShellAttachment): ShellNotificationLink;
  /** Stops background work, shuts every service down and closes the HTTP server. */
  close(): Promise<void>;
}

const COMPILE_CACHE_FLUSH_MS = 5_000;

const QUOTA_POLL_INTERVAL_MS: Record<PerformanceProfile, number> = {
  performance: 30_000,
  balanced: 60_000,
  battery: 180_000,
};

/**
 * Builds the whole server graph. This is the composition root: the only module that imports
 * api, domain, infrastructure and config together.
 */
export function createChorusApp(options: CreateAppOptions = {}): ChorusApp {
  const config = options.config ?? loadConfig();
  configureLogging({
    level: config.logLevel,
    sink: (line) => {
      process.stderr.write(`${line}\n`);
      logBuffer.record(line);
    },
  });
  const logger = getLogger("chorus");
  setWindowsDirectory(config.env.SystemRoot ?? config.env.SYSTEMROOT);
  mkdirSync(config.dataDir, { recursive: true });

  const clock = (): string => new Date().toISOString();
  const newId = (): string => randomUUID();

  const databasePath = join(config.dataDir, "chorus.sqlite");
  const unreadableRows = new UnreadableRows();
  const store = openSqliteStore({ path: databasePath, clock, unreadableRows });
  const liveOutput = new LiveOutputHub();
  const registry = { current: null as ProviderRegistry | null };
  const threadsRef = { current: null as ThreadService | null };
  const teamsRef = { current: null as TeamService | null };
  const timersRef = { current: null as TimerService | null };
  const httpRef = { server: null as Server | null };
  const remoteRef = { manager: null as RemoteListenerManager | null };

  const streamHub = new StreamHub({
    store,
    snapshot: (stream) =>
      readSnapshot(store, stream, {
        threadRuns: 10,
        teamMessages: 20,
        providers: () => registry.current?.listEntries() ?? [],
        unsavedNotice: (threadId) => threadsRef.current?.unsavedNotice(threadId) ?? null,
      }),
    limits: { maxEvents: REPLAY_MAX_EVENTS, maxBytes: REPLAY_MAX_BYTES },
  });
  const unitOfWork = new UnitOfWork(store, streamHub);

  const projects = new ProjectService({
    store,
    unitOfWork,
    files: createWorkspaceFiles(),
    clock,
    newId,
  });

  const launcherPath = nativeProgram("uriel-launcher.exe");
  const spawn = (start: SpawnCliOptions) => spawnCli(start, launcherPath);
  const mcpHub = new McpHub({
    records: new McpServerFiles(join(config.dataDir, "mcp-servers")),
    start: createMcpChildStarter(spawn),
    settings: () => {
      const { startMcpWhenUsed, mcpServerModes } = projects.getPreferences();
      return { enabled: startMcpWhenUsed, modes: mcpServerModes };
    },
    baseUrl: () => getBridgeBaseUrl(httpRef.server),
    newToken: () => randomBytes(24).toString("base64url"),
    logger: getLogger("mcpHub"),
  });

  const providers = new ProviderRegistry({
    store,
    unitOfWork,
    adapterFactory:
      options.adapterFactory ??
      createAdapterFactory(
        { env: config.env, dataDir: config.dataDir, spawn, mcpHub, logger },
        options.replayScenarios,
      ),
    onQuotaUpdated: () => {
      teamsRef.current?.notifyQuotaUpdated();
      // A limit-reset timer waits for a reset time that a fresh quota reading may now know.
      timersRef.current?.refreshLimitResets().catch((error: unknown) => {
        logger.warn("failed to refresh limit-reset timers", { error });
      });
    },
    logger,
  });
  registry.current = providers;

  const homeDir = options.homeDir ?? config.homeDir ?? homedir();
  const worktreesDir = join(config.dataDir, "worktrees");
  const git = createGitWorkspace({ env: config.env, worktreesDir });
  const terminalsRef = { current: null as TerminalService | null };
  const providerSessions = new ProviderSessionLedger({ store, clock });

  const attachments = new FileAttachmentStore({ dataDir: config.dataDir });
  const attachmentUses = new AttachmentUses({ store, files: attachments, logger });

  const memory = options.memory ?? systemMemory;
  const restores = new FolderRestores(git);
  const threads = new ThreadService({
    store,
    unitOfWork,
    liveOutput,
    providers,
    providerSessions,
    projects,
    git,
    restores,
    worktreesDir,
    scratchDir: join(config.dataDir, "scratch"),
    onThreadSettled: (threadId) => {
      terminalsRef.current?.closeByThread(threadId);
    },
    attachments: attachmentUses,
    isMemoryShort: () => isMemoryShort(memory),
    refreshStream: (stream) => streamHub.refresh(stream),
    clock,
    newId,
    logger,
  });
  threadsRef.current = threads;

  const councilDir = resolve(config.dataDir, "council");
  mkdirSync(councilDir, { recursive: true });
  const sessionLimit = (profileId: string): number =>
    providers.getEntry(profileId)?.profile.maxConcurrentSessions ??
    DEFAULT_COUNCIL_TURNS_PER_PROFILE;
  /** One-off read-only turns: council seats and the playbook share one queue per account. */
  const readOnlyTurns = new ProfileGatedTurnRunner({
    inner: new ProviderCouncilTurnRunner({
      providers,
      resolveCwd: (projectId) => (projectId === null ? councilDir : projects.resolveCwd(projectId)),
      idleLimits: () => turnIdleLimits(projects.getPreferences()),
      startsLean: () => projects.getPreferences().leanTeamAgents,
      onProviderSession: (info) => {
        providerSessions.note({
          threadId: info.councilId,
          nativeSessionId: info.sessionId,
          profile: info.profile,
        });
      },
    }),
    limitFor: sessionLimit,
  });
  const playbook = new PlaybookService({
    store,
    providers,
    turns: readOnlyTurns,
    mode: () => projects.getPreferences().playbookMode,
    clock,
    newId,
  });

  const bridge = new TeamBridge({ store, unitOfWork, clock, idGenerator: newId });
  const checkRunner = createCheckCommandRunner({
    env: config.env,
    launcherPath,
  });
  const orchestration = new OrchestrationService({ store, providers });
  const teams = new TeamService({
    store,
    unitOfWork,
    threads,
    providers,
    git,
    checkRunner,
    bridge,
    worktreesDir,
    restores,
    clock,
    idGenerator: newId,
    bridgeBaseUrl: () => getBridgeBaseUrl(httpRef.server),
    handoffs: new OrchestrationHandoffRecorder(orchestration),
    memory,
    lessons: playbook,
  });
  teamsRef.current = teams;

  const webhookPolicy = new WebhookPolicy();
  const workflows = new WorkflowService({
    store,
    unitOfWork,
    threads,
    checkRunner,
    platform: process.platform,
    policy: webhookPolicy,
    clock,
    newId,
    logger,
  });
  const schedules = new ScheduleService({
    store,
    unitOfWork,
    threads,
    policy: webhookPolicy,
    sessionLimit,
    clock,
    newId,
    logger,
  });

  const terminalJoin = new TerminalJoin({
    store: new InvitationFile(join(config.dataDir, TERMINAL_INVITATION_FILE)),
    pid: process.pid,
    port: () => getBoundAddress(httpRef.server)?.port ?? null,
    newKey: () => randomBytes(32).toString("base64url"),
    logger,
  });
  const auth = new AuthService({
    store,
    sessionToken: config.sessionToken,
    terminalJoin,
    pairingUrls: () =>
      buildPairingUrls({
        publicUrl: config.publicUrl,
        publicUrlExplicit: config.publicUrlExplicit,
        primaryServer: httpRef.server,
        remoteAddress: remoteRef.manager?.address() ?? null,
      }),
    clock,
    newId,
  });

  const previewHttpRef: { server: Server | null } = { server: null };
  const ownPorts = (): ReadonlySet<number> => {
    const ports = new Set<number>();
    const primary = getBoundAddress(httpRef.server)?.port;
    if (primary !== undefined) ports.add(primary);
    const remote = remoteRef.manager?.address()?.port;
    if (remote !== undefined) ports.add(remote);
    const previewPort = getBoundAddress(previewHttpRef.server)?.port;
    if (previewPort !== undefined) ports.add(previewPort);
    return ports;
  };
  const previewOrigin = (): string | null => {
    const port = getBoundAddress(previewHttpRef.server)?.port;
    return port === undefined ? null : `http://127.0.0.1:${port}`;
  };
  const preview = new PreviewService({
    proxy: createLoopbackProxy(),
    scanner: createLocalServerScanner({ env: config.env, ownPorts }),
    clock,
    newId,
    ownPorts,
    previewOrigin,
  });
  const previewHttp = createPreviewHttpServer({ auth, preview, audience: "isolated", logger });
  previewHttpRef.server = previewHttp.server;

  const terminals = new TerminalService({
    spawner: createNodePtySpawner({ env: config.env, logger }),
    liveOutput,
    resolveCwd: (projectId, threadId) => projects.resolveCwd(projectId, threadId),
    newId,
    logger,
  });
  terminalsRef.current = terminals;

  const usage = new UsageHistoryService({
    store,
    preferences: () => projects.getPreferences(),
    clock,
  });
  const usageSummary = new UsageSummaryService({
    store,
    scanner: new ExternalUsageScanner({
      readers: [
        new ClaudeCodeUsageReader({ configDir: join(homeDir, ".claude") }),
        new CodexUsageReader({ codexHome: join(homeDir, ".codex") }),
        new OpencodeUsageReader({ dataDir: join(homeDir, ".local", "share", "opencode") }),
      ],
      store,
    }),
    getPreferences: () => projects.getPreferences(),
    now: () => new Date(),
    claudeLifetime: new ClaudeStatsCacheReader({ configDir: join(homeDir, ".claude") }),
    codexThreads: new CodexThreadTotalsReader({ codexHome: join(homeDir, ".codex") }),
  });
  const maintenance = new MaintenanceService({
    store,
    threads,
    terminals,
    attachments: attachmentUses,
    checkpoints: new OldCheckpoints({ store, unitOfWork, git, logger }),
    preferences: () => projects.getPreferences(),
    logs: logBuffer,
    clock,
  });

  const commandRunner = options.commandRunner ?? new SystemCommandRunner({ env: config.env });
  const backends = new BackendService({
    store,
    vault: options.tokenVault ?? new DpapiTokenVault(),
    adapters: {
      claude: new ClaudeAdapter(homeDir, commandRunner),
      codex: new CodexAdapter(homeDir, commandRunner),
      opencode: new OpenCodeAdapter(homeDir, commandRunner),
      qwen: new QwenAdapter(homeDir, commandRunner),
    },
    prober: new HttpEndpointProber(),
    envDetector: new StaticEnvConflictDetector(Object.keys(config.env)),
    switchboard: new FileSwitchboardSource(homeDir),
    clock,
    newId,
  });

  const timers = new TimerService({
    store,
    threads,
    teams,
    terminals,
    consoles: options.timerConsoles ?? createTerminalConsoles(config.env, logger),
    providers,
    logger: getLogger("timers"),
  });
  timersRef.current = timers;

  const councilStore = openSqliteCouncilStore({ path: databasePath, unreadableRows });
  const councils = new CouncilService({
    turnRunner: readOnlyTurns,
    store: councilStore,
    modelResolver: new PreferencesCouncilModelResolver({
      preferences: () => projects.getPreferences(),
      providerEntries: () => providers.listEntries(),
    }),
    clock,
    idGenerator: newId,
  });

  const shellLinks = new Set<ShellNotificationLink>();
  let shuttingDown = false;
  let preferencesQueue: Promise<void> = Promise.resolve();
  let startupRemoteSync: Promise<void> = Promise.resolve();
  let closePromise: Promise<void> | null = null;

  const followTerminalJoin = (preferences: Preferences): boolean =>
    runGuarded(logger, "terminals cannot join", {}, () => {
      terminalJoin.follow(preferences.terminalJoin);
    });
  /** A setting that cannot be followed is switched off: the owner then sees it and can try again. */
  const startTerminalJoin = (): void => {
    if (followTerminalJoin(projects.getPreferences())) return;
    runGuarded(logger, "the setting for terminals could not be switched off", {}, () => {
      projects.updatePreferences({ patch: { terminalJoin: false } });
    });
  };

  const rpcProjects: ProjectServicePort = {
    addProject: (params) => projects.addProject(params),
    updateProject: (params) => projects.updateProject(params),
    removeProject: (params) => {
      const threadsInProject = store
        .listThreads({ projectId: params.projectId, includeArchived: true })
        .filter((thread) => !thread.scratch);
      const threadIds = threadsInProject.map((thread) => thread.id);
      const deleteTheirAttachments = attachmentUses.beforeDelete(threadIds);
      const result = projects.removeProject(params);
      deleteTheirAttachments();
      threads.closeRemovedThreads(threadIds);
      terminals.closeByProject(params.projectId);
      for (const threadId of threadIds) terminals.closeByThread(threadId);
      return result;
    },
    listProjects: () => projects.listProjects(),
    resolveCwd: (projectId, threadId) => projects.resolveCwd(projectId, threadId),
    searchFiles: (params) => projects.searchFiles(params),
    readFile: (params) => projects.readFile(params),
    writeFile: (params, caller) => projects.writeFile(params, caller),
    getPreferences: () => projects.getPreferences(),
    updatePreferences: (params) => {
      // Not in the queue: a change that has to wait must not keep the key for terminals working.
      if (params.patch.terminalJoin === false) terminalJoin.follow(false);
      const task = preferencesQueue.then(async () => {
        if (shuttingDown) throw new ConflictError("Server is shutting down");
        const { previous, next } = projects.previewPreferencesUpdate(params);
        const changedRemote = remoteSettingsChanged(previous.remote, next.remote);
        const changedJoin = previous.terminalJoin !== next.terminalJoin;
        const manager = remoteRef.manager;
        if (changedRemote && manager !== null) {
          await manager.sync(next.remote);
        }
        try {
          if (changedJoin) terminalJoin.follow(next.terminalJoin);
          const updated = projects.updatePreferences(params);
          if (
            options.startBackgroundWork !== false &&
            previous.performanceProfile !== updated.performanceProfile
          ) {
            providers.startPolling(QUOTA_POLL_INTERVAL_MS[updated.performanceProfile]);
          }
          if (previous.playbookMode !== updated.playbookMode) playbook.modeChanged();
          return updated;
        } catch (error) {
          if (changedJoin) followTerminalJoin(previous);
          if (changedRemote && manager !== null) {
            await manager.sync(previous.remote).catch((rollbackError: unknown) => {
              logger.warn("failed to roll back remote listener after preferences error", {
                error: rollbackError,
              });
            });
          }
          throw error;
        }
      });
      preferencesQueue = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
  };

  const folderFs = createNodeFolderFs({ homeDir, env: config.env });
  const folders = new FolderService({
    fs: folderFs,
    projectPaths: () => projects.listProjects().map((project) => project.path),
  });

  const innerRpc = createRpcRouter({
    projects: rpcProjects,
    providers,
    threads,
    teams,
    terminals,
    auth,
    workflows,
    schedules,
    preview,
    usage,
    maintenance,
    orchestration,
    usageSummary,
    backends,
    timers,
    councils,
    folders,
    playbook,
    projectFacts: new ProjectFactsService({ projects: store, files: new InstructionFiles() }),
    mcpServers: mcpHub,
    threadLookup: store,
    uploads: attachments,
    attachmentUses,
  });
  const rpc: RpcRouter = {
    dispatch(method, params, caller) {
      if (shuttingDown) return Promise.reject(new ConflictError("Server is shutting down"));
      return innerRpc.dispatch(method, params, caller);
    },
  };

  const sharedHttpDeps: Omit<HttpServerDeps, "teamBridge" | "mcpHub"> = {
    auth,
    terminalJoin,
    attachments,
    rpc,
    streamHub,
    liveOutput,
    preview,
    council: councils,
    serveStatic: config.webDir !== null ? createStaticFileHandler(config.webDir) : undefined,
    logger,
  };

  const http = createHttpServer({
    ...sharedHttpDeps,
    teamBridge: bridge,
    mcpHub,
    workflows,
    schedules,
    webhookPolicy,
  });
  httpRef.server = http.server;

  const remoteListener = new RemoteListenerManager({
    httpDeps: sharedHttpDeps,
    primaryAddress: () => getBoundAddress(http.server),
    logger,
  });
  remoteRef.manager = remoteListener;

  http.server.once("listening", () => {
    if (shuttingDown) return;

    previewHttp.server.once("error", (error) => {
      logger.warn("failed to start isolated preview listener", { error });
    });
    previewHttp.listen(0, "127.0.0.1");

    const initialRemote = projects.getPreferences().remote;
    startTerminalJoin();
    if (initialRemote.enabled) {
      startupRemoteSync = remoteListener.sync(initialRemote).catch((error: unknown) => {
        logger.warn("failed to start configured remote listener at startup", {
          host: initialRemote.host,
          port: initialRemote.port,
          error,
        });
      });
    }

    if (options.startBackgroundWork !== false) {
      // One step that fails, for example on a locked database, must not end the server.
      const steps: Record<string, () => void> = {
        "threads.recover": () => threads.recoverOnStartup(),
        "threads.timers": () => threads.startLifecycleTimers(options.lifecycleSweepMs),
        "orchestration.discard": () => orchestration.discardActiveHandoffs(),
        "playbook.recover": () => playbook.recoverOnStartup(),
        "teams.recover": () => teams.recoverOnStartup(),
        "councils.recover": () => councils.recoverOnStartup(),
        "workflows.recover": () => workflows.recoverOnStartup(),
        "workflows.timers": () => workflows.startTimers(),
        "schedules.recover": () => schedules.recoverOnStartup(),
        "schedules.timers": () => schedules.startTimers(),
        "usage.prune": () => usage.pruneExpired(),
        "usage.timers": () => usage.startTimers(),
        "maintenance.timers": () => maintenance.startTimers(),
        "usageSummary.start": () => usageSummary.start(),
        "providers.polling": () =>
          providers.startPolling(
            QUOTA_POLL_INTERVAL_MS[projects.getPreferences().performanceProfile],
          ),
        "providers.probe": () => providers.probeEnabledInBackground(),
        "folders.warm": () => folderFs.warm(),
      };
      for (const [step, run] of Object.entries(steps)) {
        runGuarded(logger, "startup step failed", { step }, run);
      }
      timers.start().catch((error: unknown) => {
        logger.warn("failed to start timers", { error });
      });
    }
  });

  return {
    server: http.server,
    sessionToken: config.sessionToken,
    attachShell(attachment) {
      const link = connectShellNotifications({
        hub: streamHub,
        shell: attachment.shell,
        isWindowFocused: attachment.isWindowFocused,
        notificationsEnabled: () => projects.getPreferences().notifications,
        logger: getLogger("shell"),
      });
      shellLinks.add(link);
      return {
        close() {
          shellLinks.delete(link);
          link.close();
        },
      };
    },
    close(): Promise<void> {
      if (closePromise !== null) return closePromise;
      shuttingDown = true;
      closePromise = (async () => {
        try {
          runGuarded(logger, "running replies could not be saved", {}, () => threads.saveRunning());
          terminalJoin.close();
          for (const link of shellLinks) link.close();
          shellLinks.clear();
          await startupRemoteSync.catch(() => undefined);
          await preferencesQueue.catch(() => undefined);
          timers.stop();
          await usageSummary.stop();
          await councils.shutdown();
          await playbook.shutdown();
          councilStore.close();
          usage.stopTimers();
          maintenance.stopTimers();
          await providers.close();
          await teams.shutdown();
          await schedules.shutdown();
          await workflows.shutdown();
          await threads.shutdown();
          await mcpHub.close();
          terminals.shutdown();
          liveOutput.shutdown();
          await remoteListener.close();
          await previewHttp.close();
          await http.close();
        } finally {
          store.close();
        }
      })();
      return closePromise;
    },
  };
}

function remoteSettingsChanged(left: Preferences["remote"], right: Preferences["remote"]): boolean {
  return left.enabled !== right.enabled || left.host !== right.host || left.port !== right.port;
}

/** Orca terminals through the `orca` command, and any other Windows console through the helper. */
function createTerminalConsoles(
  env: NodeJS.ProcessEnv,
  logger: Logger,
): MessageDispatcherPort & TerminalListerPort & TerminalFocusPort {
  const unavailable = new Set<"orca" | "universal">();
  return new CompositeTerminalAdapter(
    new OrcaTerminalAdapter(resolveOrcaCliPath(env)),
    new UniversalTerminalAdapter({ helperPath: nativeProgram("win-console-helper.exe") }),
    {
      onError: (source, error) => {
        if (unavailable.has(source)) return;
        unavailable.add(source);
        logger.warn("terminal source unavailable", { source, error });
      },
      onRecover: (source) => {
        if (unavailable.delete(source)) logger.info("terminal source recovered", { source });
      },
    },
  );
}

/** `scripts/build-native.mjs` puts these in `apps/server/dist/native`, beside the bundle. */
function nativeProgram(name: "win-console-helper.exe" | "uriel-launcher.exe"): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const distDir = basename(here) === "src" ? join(here, "..", "dist") : here;
  return join(distDir, "native", name);
}

/** At 0 the replay provider would also skip the pauses a scenario asks for. */
const REPLAY_STEP_MS = 1;

interface AdapterFactoryDeps {
  env: NodeJS.ProcessEnv;
  dataDir: string;
  spawn: (options: SpawnCliOptions) => CliProcess;
  mcpHub: McpHubPort;
  logger: Logger;
}

function createAdapterFactory(
  shared: AdapterFactoryDeps,
  replayScenarios: CreateAppOptions["replayScenarios"],
): AdapterFactory {
  return (profile) => {
    const deps = {
      ...shared,
      clock: () => new Date().toISOString(),
      newId: () => randomUUID(),
    };
    if (replayScenarios !== undefined) {
      const options = { scenarios: replayScenarios, stepDelayMs: REPLAY_STEP_MS };
      return createReplayAdapter({ ...profile, kind: "replay" }, deps, options);
    }
    switch (profile.kind) {
      case "claude":
        return createClaudeAdapter(profile, deps);
      case "codex":
        return createCodexAdapter(profile, deps);
      case "acp":
        return createAcpAdapter(profile, deps);
      case "qwen":
        return createQwenAdapter(profile, deps);
      case "hermes":
        return createHermesAdapter(profile, deps);
      case "tui":
        return createTuiBridgeAdapter(profile, deps);
      case "replay":
        return createReplayAdapter(profile, deps);
    }
  };
}

export function createApp(): Server {
  const app = createChorusApp();
  app.server.once("close", () => {
    void app.close();
  });
  return app.server;
}

function canonicalPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return resolve(filePath);
  }
}

function isMainEntrypoint(argv1: string | undefined, metaUrl: string): boolean {
  if (argv1 === undefined) return false;
  const entryPath = canonicalPath(argv1);
  const selfPath = canonicalPath(fileURLToPath(metaUrl));
  return process.platform === "win32"
    ? entryPath.toLowerCase() === selfPath.toLowerCase()
    : entryPath === selfPath;
}

/**
 * How long an orderly shutdown may take, as long as the desktop shell and the terminal wait for it. A
 * request in flight would otherwise hold the server for ever: Node stops timing requests out once
 * `close()` was called, and whoever started the server may be gone.
 */
const SHUTDOWN_LIMIT_MS = 8_000;

/** Takes the data folder, or says on stderr who has it, sets the exit code and returns null. */
async function lockOwnDataFolder(config: Config): Promise<DataFolderLock | null> {
  const tellShell = (message: ShellOutbound): void => {
    if (config.shellStdio) process.stdout.write(formatShellOutbound(message));
  };
  try {
    return await lockDataFolder(config.dataDir, {
      onWaiting: () => tellShell({ type: "chorus.waiting" }),
    });
  } catch (error) {
    if (!(error instanceof DataFolderInUseError)) throw error;
    tellShell({ type: "chorus.inUse", byUriel: error.byUriel });
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
    return null;
  }
}

async function runServer(): Promise<void> {
  ignoreProgramsInWorkingFolder();
  const config = loadConfig();
  forgetCompileCacheFolder();
  // Not in createChorusApp: this belongs to the process, and a test may open two apps on one folder.
  const lock = await lockOwnDataFolder(config);
  if (lock === null) return;
  process.once("exit", () => lock.release());
  const app = createChorusApp({ config });
  const logger = getLogger("chorus");
  if (lock.problem !== null) {
    logger.warn("the data folder could not be locked", { error: lock.problem });
  }
  let exiting = false;
  const handleShutdown = (signal: string, exitCode = 0): void => {
    if (exiting) return;
    exiting = true;
    logger.info("shutting down", { signal });
    setTimeout(() => {
      logger.error("shutdown took too long", { limitMs: SHUTDOWN_LIMIT_MS });
      process.exit(1);
    }, SHUTDOWN_LIMIT_MS).unref();
    void app.close().then(
      () => process.exit(exitCode),
      (error: unknown) => {
        logger.error("shutdown failed", { error });
        process.exit(1);
      },
    );
  };
  process.once("SIGINT", () => handleShutdown("SIGINT"));
  process.once("SIGTERM", () => handleShutdown("SIGTERM"));
  // What the shell last said about its window. Before it says anything there is no window, which
  // is how the former Electron shell counted it too, so a notification may show.
  const shellState = { windowFocused: false };
  const shell = config.shellStdio
    ? attachShellStdio({
        input: process.stdin,
        output: process.stdout,
        onShutdown: (reason) =>
          handleShutdown(reason === "requested" ? "shell shutdown" : "shell disconnected"),
        onWindowFocus: (focused) => {
          shellState.windowFocused = focused;
        },
      })
    : null;
  app.server.on("error", (error) => {
    logger.error("HTTP server error", { host: config.host, port: config.port, error });
    handleShutdown("HTTP server error", 1);
  });
  app.server.listen(config.port, config.host, () => {
    const bound = getBoundAddress(app.server);
    const port = bound?.port ?? config.port;
    const host = bound?.host ?? config.host;
    logger.info("listening", { host, port });
    // Node writes its compile cache only when the process ends by itself, and the desktop shell
    // may end a slow shutdown. Without a cache folder this does nothing.
    setTimeout(flushCompileCache, COMPILE_CACHE_FLUSH_MS).unref();
    shell?.send({ type: "chorus.ready", port });
    if (shell !== null) {
      app.attachShell({ shell, isWindowFocused: () => shellState.windowFocused });
    }
    if (shell === null) {
      const launchHost = host.includes(":") ? `[${host === "::" ? "::1" : host}]` : host;
      process.stdout.write(
        `Uriel listening at http://${host === "0.0.0.0" ? "127.0.0.1" : launchHost}:${port}/#token=${app.sessionToken}\n`,
      );
    }
  });
}

if (isMainEntrypoint(process.argv[1], import.meta.url)) void runServer();
