/**
 * The permission rules that keep an OpenCode session read-only (checked live on opencode 2.4.6).
 * OpenCode's own `plan` agent denies only `edit`: it still runs `shell`. So Chorus launches
 * `opencode acp` with an inline config whose rules deny everything and then allow the read-only
 * tools. The last matching rule wins, and the inline config is applied after the agents'
 * built-in rules, the user's files and the project's `opencode.json`. A denied tool is not even
 * offered to the model. The rule format (`permissions`, `action`, `resource`, `effect`) is
 * OpenCode 2.x, so the flavor refuses read-only outside the 2.x releases it was checked on.
 *
 * A team reviewer reports through Uriel's own MCP bridge (`chorus-team`), whose tools write to
 * Uriel's state and not to the repository. OpenCode names an MCP tool's action `<server>_<tool>`,
 * so those five actions, and only those, are allowed back in after the blanket deny. Every other
 * MCP server and tool, including the Code Mode `execute` tool, stays denied.
 */
export const TEAM_BRIDGE_SERVER = "chorus-team";
export const TEAM_BRIDGE_TOOLS: readonly string[] = [
  "team_post",
  "team_inbox",
  "ask_agent",
  "report_status",
  "submit_result",
];

interface PermissionRule {
  action: string;
  resource: string;
  effect: "allow" | "deny";
}

const rule = (
  action: string,
  effect: PermissionRule["effect"],
  resource = "*",
): PermissionRule => ({
  action,
  resource,
  effect,
});

const READ_ONLY_RULES: readonly PermissionRule[] = [
  rule("*", "deny"),
  rule("read", "allow"),
  rule("grep", "allow"),
  rule("glob", "allow"),
  ...TEAM_BRIDGE_TOOLS.map((tool) => rule(mcpAction(TEAM_BRIDGE_SERVER, tool), "allow")),
  rule("read", "deny", "*.env"),
  rule("read", "deny", "*.env.*"),
  rule("read", "allow", "*.env.example"),
  rule("edit", "deny"),
  rule("shell", "deny"),
  rule("webfetch", "deny"),
  rule("websearch", "deny"),
  rule("subagent", "deny"),
];

/** OpenCode keeps letters, digits, `_` and `-` in an MCP action name; any other character becomes `_`. */
function mcpAction(server: string, tool: string): string {
  return `${server}_${tool}`.replace(/[^A-Za-z0-9_-]/g, "_");
}

/**
 * The value for `OPENCODE_CONFIG_CONTENT`. A config the caller already set there is kept (their
 * providers and models), with the read-only rules appended so they decide last; one that is not
 * a JSON object cannot be merged and is replaced.
 */
export function readOnlyConfigContent(existing: string | undefined): string {
  const base = parseObject(existing);
  const earlier = Array.isArray(base.permissions) ? (base.permissions as unknown[]) : [];
  return JSON.stringify({ ...base, permissions: [...earlier, ...READ_ONLY_RULES] });
}

function parseObject(text: string | undefined): Record<string, unknown> {
  if (text === undefined || text.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
