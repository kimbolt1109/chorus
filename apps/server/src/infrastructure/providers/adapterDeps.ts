import type { McpHubPort } from "@/domain/mcpHub/mcpHubPorts.js";
import type { CliProcess, SpawnCliOptions } from "@/infrastructure/process/cliProcess.js";
import type { Logger } from "@/lib/logger.js";

/**
 * What every provider adapter receives from the composition root. Adapters never read the
 * process environment, the clock or Math.random directly, so tests can replay transcripts
 * deterministically and assert the exact command line an adapter builds.
 */
export interface AdapterDeps {
  /** Environment for spawned CLIs, loaded once by src/config.ts. */
  env: Record<string, string | undefined>;
  /** Directory Chorus owns for per-profile state (lean profiles, the agy private profile). */
  dataDir: string;
  /** ISO-8601 timestamp of now. */
  clock: () => string;
  /** Unique ids for items and requests the adapter mints itself. */
  newId: () => string;
  /** spawnCli in production; tests substitute a launcher that runs tests/support/fakeCli.mjs. */
  spawn: (options: SpawnCliOptions) => CliProcess;
  logger: Logger;
  /** Starts the owner's MCP servers when they are used. Without it the CLI starts them itself. */
  mcpHub?: McpHubPort;
}
