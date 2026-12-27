import type { McpChild, McpLaunch, StartMcpChild } from "@/domain/mcpHub/mcpHubPorts.js";
import { readMcpMessage, type McpMessage } from "@/domain/mcpHub/mcpMessages.js";
import type { CliProcess, SpawnCliOptions } from "@/infrastructure/process/cliProcess.js";
import { commandStart } from "@/infrastructure/process/commandStart.js";

import { BoundedMessages } from "./boundedMessages.js";

/** An MCP server ends when its input does; one that does not is ended with all it started. */
const STOP_GRACE_MS = 1_500;

/** Starts stdio MCP servers. What one writes to stderr may hold secrets, so nothing of it is kept. */
export function createMcpChildStarter(
  spawn: (options: SpawnCliOptions) => CliProcess,
): StartMcpChild {
  return (launch: McpLaunch): McpChild => {
    const child = spawn({
      ...commandStart(launch.command, launch.args, launch.env),
      cwd: launch.cwd,
      env: launch.env,
      stderrTailBytes: 0,
      lineSplitter: new BoundedMessages(),
    });
    let stopped: Promise<void> | null = null;
    return {
      send: (message) => child.write(JSON.stringify(message)),
      messages: readMessages(child.lines),
      stop: () => (stopped ??= child.terminate(STOP_GRACE_MS).then(() => undefined)),
    };
  };
}

/** Leaves out what is not a message: many servers print a greeting. */
async function* readMessages(lines: AsyncIterable<string>): AsyncGenerator<McpMessage> {
  for await (const line of lines) {
    const message = parse(line);
    if (message !== null) yield message;
  }
}

function parse(line: string): McpMessage | null {
  try {
    return readMcpMessage(JSON.parse(line));
  } catch {
    return null;
  }
}
