/** Uriel's own MCP server for team agents. Its tools write to Uriel's board, not to the project. */
export const TEAM_BRIDGE_SERVER = "chorus-team";
export const TEAM_BRIDGE_TOOLS: readonly string[] = [
  "team_status",
  "team_post",
  "team_inbox",
  "ask_agent",
  "report_status",
  "submit_result",
];
