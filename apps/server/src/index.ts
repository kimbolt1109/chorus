import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { createHttpServer } from "@/api/httpServer.js";
import { createRpcRouter } from "@/api/rpcRouter.js";
import { loadConfig, type Config } from "@/config.js";
import { AuthService } from "@/domain/auth/authService.js";
import { ProjectService } from "@/domain/projects/projectService.js";
import { ProviderRegistry } from "@/domain/providers/providerRegistry.js";
import type { AdapterFactory } from "@/domain/providers/providerPorts.js";
import { LiveOutputHub } from "@/domain/streams/liveOutput.js";
import { readSnapshot } from "@/domain/streams/snapshots.js";
import { StreamHub } from "@/domain/streams/streamHub.js";
import { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { TeamBridge } from "@/domain/teams/teamBridge.js";
import { TeamService } from "@/domain/teams/teamService.js";
import { TerminalService } from "@/domain/terminals/terminalService.js";
import { ThreadService } from "@/domain/threads/threadService.js";
import { FileAttachmentStore } from "@/infrastructure/attachments/fileAttachmentStore.js";
import { createWorkspaceFiles } from "@/infrastructure/files/workspaceFiles.js";
import { createGitWorkspace } from "@/infrastructure/git/gitWorkspace.js";
import { createStaticFileHandler } from "@/infrastructure/http/staticFileHandler.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import { createAcpAdapter } from "@/infrastructure/providers/acp/acpAdapter.js";
import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { createCodexAdapter } from "@/infrastructure/providers/codex/codexAdapter.js";
import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import { createCheckCommandRunner } from "@/infrastructure/process/checkCommandRunner.js";
import { spawnCli } from "@/infrastructure/process/cliProcess.js";
import { createNodePtySpawner } from "@/infrastructure/terminals/nodePtySpawner.js";
import { configureLogging, getLogger, type Logger } from "@/lib/logger.js";

export interface CreateAppOptions {
  /** Pre-built config; built from the environment when omitted. */
  config?: Config;
  /** Test seam: replaces the per-kind adapter factory. */
  adapterFactory?: AdapterFactory;
  /** Starts quota polling and startup recovery unless set to false (tests). */
  startBackgroundWork?: boolean;
}

export interface ChorusApp {
  readonly server: Server;
  readonly sessionToken: string;
  /** Stops background work, shuts every service down and closes the HTTP server. */
  close(): Promise<void>;
}

const QUOTA_POLL_INTERVAL_MS = 60_000;

/**
 * Builds the whole server graph. This is the composition root: the only module that imports
 * api, domain, infrastructure and config together.
 */
export function createChorusApp(options: CreateAppOptions = {}): ChorusApp {
  const config = options.config ?? loadConfig();
  configureLogging({ level: config.logLevel });
  const logger = getLogger("chorus");
  mkdirSync(config.dataDir, { recursive: true });

  const clock = (): string => new Date().toISOString();
  const newId = (): string => randomUUID();

  const store = openSqliteStore({ path: join(config.dataDir, "chorus.sqlite"), clock });
  const liveOutput = new LiveOutputHub();
  const registry = { current: null as ProviderRegistry | null };
  const streamHub = new StreamHub({
    store,
    snapshot: (stream) =>
      readSnapshot(store, stream, {
        threadRuns: 10,
        teamMessages: 20,
        providers: () => registry.current?.listEntries() ?? [],
      }),
    limits: { maxEvents: 512, maxBytes: 2_097_152 },
  });
  const unitOfWork = new UnitOfWork(store, streamHub);

  const providers = new ProviderRegistry({
    store,
    unitOfWork,
    adapterFactory: createAdapterDepsFactory(
      config.env,
      config.dataDir,
      logger,
      options.adapterFactory,
    ),
    logger,
  });
  registry.current = providers;

  const projects = new ProjectService({
    store,
    unitOfWork,
    files: createWorkspaceFiles(),
    clock,
    newId,
  });

  const worktreesDir = join(config.dataDir, "worktrees");
  const git = createGitWorkspace({ env: config.env });

  const threads = new ThreadService({
    store,
    unitOfWork,
    liveOutput,
    providers,
    projects,
    git,
    worktreesDir,
    clock,
    newId,
    logger,
  });

  const bridge = new TeamBridge({ store, unitOfWork, clock, idGenerator: newId });
  const teams = new TeamService({
    store,
    unitOfWork,
    threads,
    providers,
    git,
    checkRunner: createCheckCommandRunner({ env: config.env }),
    bridge,
    worktreesDir,
    clock,
    idGenerator: newId,
    bridgeBaseUrl: () => `http://127.0.0.1:${config.port}`,
  });

  const auth = new AuthService({
    store,
    sessionToken: config.sessionToken,
    pairingUrls: () => [`${config.publicUrl}/?token=${config.sessionToken}`],
    clock,
    newId,
  });

  const terminals = new TerminalService({
    spawner: createNodePtySpawner({ env: config.env, logger }),
    liveOutput,
    resolveCwd: projects.resolveCwd,
    newId,
    logger,
  });

  const rpc = createRpcRouter({ projects, providers, threads, teams, terminals, auth });

  const http = createHttpServer({
    auth,
    attachments: new FileAttachmentStore({ dataDir: config.dataDir }),
    rpc,
    streamHub,
    liveOutput,
    teamBridge: bridge,
    serveStatic: config.webDir !== null ? createStaticFileHandler(config.webDir) : undefined,
  });

  if (options.startBackgroundWork !== false) {
    providers.startPolling(QUOTA_POLL_INTERVAL_MS);
  }
  threads.recoverOnStartup();
  teams.recoverOnStartup();

  return {
    server: http.server,
    sessionToken: config.sessionToken,
    async close() {
      providers.close();
      await teams.shutdown();
      await threads.shutdown();
      terminals.shutdown();
      liveOutput.shutdown();
      await http.close();
      store.close();
    },
  };
}

function createAdapterDepsFactory(
  env: NodeJS.ProcessEnv,
  dataDir: string,
  logger: Logger,
  override?: AdapterFactory,
): AdapterFactory {
  if (override !== undefined) return override;
  return (profile) => {
    const deps = {
      env,
      dataDir,
      clock: () => new Date().toISOString(),
      newId: () => randomUUID(),
      spawn: spawnCli,
      logger,
    };
    switch (profile.kind) {
      case "claude":
        return createClaudeAdapter(profile, deps);
      case "codex":
        return createCodexAdapter(profile, deps);
      case "acp":
        return createAcpAdapter(profile, deps);
      case "replay":
        return createReplayAdapter(profile, deps);
    }
  };
}

export function createApp(): Server {
  return createChorusApp().server;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig();
  const app = createChorusApp({ config });
  app.server.listen(config.port, config.host, () => {
    getLogger("chorus").info("listening", { port: config.port, host: config.host });
  });
}
