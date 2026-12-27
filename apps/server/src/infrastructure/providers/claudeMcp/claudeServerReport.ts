import { isObject, objectIn, stringsIn } from "./claudeConfigFiles.js";

/** An MCP server as Claude Code reports it to a host. */
export interface ReportedServer {
  name: string;
  status: string;
  /** Claude Code calls a plugin's server and one from `--mcp-config` both "dynamic". */
  scope: string;
  command: string | null;
  args: string[];
}

/** Reads Claude Code's answer to the control request `mcp_status`. */
export function readServerReport(answer: unknown): ReportedServer[] {
  if (!isObject(answer) || !Array.isArray(answer.mcpServers)) return [];
  return answer.mcpServers.filter(isObject).flatMap((server) => {
    const { name, status, scope, source } = server;
    if (typeof name !== "string" || typeof status !== "string") return [];
    const config = objectIn(server, "config");
    return [
      {
        name,
        status,
        scope: source === "plugin" ? "plugin" : typeof scope === "string" ? scope : "",
        command: typeof config.command === "string" ? config.command : null,
        args: stringsIn(config, "args"),
      },
    ];
  });
}
