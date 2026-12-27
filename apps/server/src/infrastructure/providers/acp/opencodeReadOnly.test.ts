import { describe, expect, it } from "vitest";

import { TeamBridge } from "@/domain/teams/teamBridge.js";
import type { TeamSessionPoolDeps } from "@/domain/teams/teamSessionPool.js";
import { TeamSessionPool } from "@/domain/teams/teamSessionPool.js";
import { readOnlyConfigContent } from "@/infrastructure/providers/acp/opencodeReadOnly.js";
import {
  TEAM_BRIDGE_SERVER,
  TEAM_BRIDGE_TOOLS,
} from "@/infrastructure/providers/teamBridgeTools.js";
import { createStreamRig } from "@tests/support/streams.js";

interface Rule {
  action: string;
  resource: string;
  effect: string;
}

function rules(content: string): Rule[] {
  return (JSON.parse(content) as { permissions: Rule[] }).permissions;
}

/** OpenCode applies the last rule that matches, so evaluate the list the same way. */
function effectOf(list: Rule[], action: string, resource: string): string {
  const matching = list.filter(
    (rule) =>
      (rule.action === "*" || rule.action === action) &&
      (rule.resource === "*" ||
        rule.resource === resource ||
        (rule.resource.startsWith("*") && resource.endsWith(rule.resource.slice(1)))),
  );
  return matching.at(-1)?.effect ?? "none";
}

describe("readOnlyConfigContent", () => {
  const list = rules(readOnlyConfigContent(undefined));

  it("denies everything first, then allows only reading and searching", () => {
    expect(list[0]).toEqual({ action: "*", resource: "*", effect: "deny" });
    for (const action of ["read", "grep", "glob"]) {
      expect(effectOf(list, action, "src/index.ts")).toBe("allow");
    }
  });

  it("denies writing, shell commands, fetching, searching the web and sub-agents", () => {
    for (const action of ["edit", "write", "patch", "shell", "bash", "webfetch", "websearch"]) {
      expect(effectOf(list, action, "anything")).toBe("deny");
    }
    expect(effectOf(list, "subagent", "general")).toBe("deny");
    expect(effectOf(list, "external_directory", "C:\\other")).toBe("deny");
    expect(effectOf(list, "some_future_tool", "x")).toBe("deny");
  });

  describe("the team bridge's own tools", () => {
    const bridgeActions = TEAM_BRIDGE_TOOLS.map((tool) => `${TEAM_BRIDGE_SERVER}_${tool}`);

    it("allows exactly the bridge's tools, by their `<server>_<tool>` action", () => {
      expect(bridgeActions).toEqual([
        "chorus-team_team_status",
        "chorus-team_team_post",
        "chorus-team_team_inbox",
        "chorus-team_ask_agent",
        "chorus-team_report_status",
        "chorus-team_submit_result",
      ]);
      for (const action of bridgeActions) expect(effectOf(list, action, "*")).toBe("allow");
      const allowed = list.filter(
        (entry) => entry.effect === "allow" && entry.action.startsWith("chorus-team"),
      );
      expect(allowed.map((entry) => entry.action)).toEqual(bridgeActions);
      expect(allowed.every((entry) => entry.resource === "*")).toBe(true);
    });

    it("keeps every other MCP server and tool, and Code Mode's execute, denied", () => {
      for (const action of [
        "chorus-team_unknown_tool",
        "chorus-team",
        "chorus-team_*",
        "chorus-teams_submit_result",
        "other-mcp_submit_result",
        "execute",
        "opencode_read_mcp_resource",
        "opencode_list_mcp_resources",
        "skill",
        "generate_image",
        "question",
      ]) {
        expect(effectOf(list, action, "*")).toBe("deny");
      }
    });

    it("leaves edit, shell, webfetch, websearch and subagent denied after the allows", () => {
      const lastAllow = Math.max(
        ...bridgeActions.map((a) => list.findIndex((r) => r.action === a)),
      );
      for (const action of ["edit", "shell", "webfetch", "websearch", "subagent"]) {
        const at = list.findIndex((entry) => entry.action === action);
        expect(at).toBeGreaterThan(lastAllow);
        expect(list[at]?.effect).toBe("deny");
        expect(effectOf(list, action, "*")).toBe("deny");
      }
    });

    it("matches the tools and the server name the real bridge exposes", () => {
      const rig = createStreamRig();
      const bridge = new TeamBridge({ store: rig.store, unitOfWork: rig.unitOfWork });
      // A worker is offered every tool; the other roles have a part of them.
      const worker = bridge.mintToken({
        runId: "run-1",
        taskId: "task-1",
        threadId: "thread-w",
        role: "worker",
        label: "Worker",
      });
      expect(bridge.listTools(worker).map((tool) => tool.name)).toEqual([...TEAM_BRIDGE_TOOLS]);

      const pool = new TeamSessionPool({
        bridge,
        bridgeBaseUrl: () => "http://127.0.0.1:1",
      } as unknown as TeamSessionPoolDeps);
      const { mcpServers } = pool.mcpForThread({
        runId: "run-1",
        taskId: null,
        threadId: "thread-1",
        role: "reviewer",
        label: "Reviewer",
      });
      expect(mcpServers?.map((server) => server.name)).toEqual([TEAM_BRIDGE_SERVER]);
    });
  });

  it("keeps secrets files unreadable but leaves the example file readable", () => {
    expect(effectOf(list, "read", "project\\.env")).toBe("deny");
    expect(effectOf(list, "read", "project\\prod.env")).toBe("deny");
    expect(effectOf(list, "read", "project\\.env.example")).toBe("allow");
  });

  it("keeps an inline config the caller already set and appends the rules after theirs", () => {
    const content = readOnlyConfigContent(
      JSON.stringify({
        model: "opencode-go/muse-ember-1.1-free",
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
      }),
    );
    const parsed = JSON.parse(content) as { model: string; permissions: Rule[] };
    expect(parsed.model).toBe("opencode-go/muse-ember-1.1-free");
    expect(parsed.permissions[0]).toEqual({ action: "*", resource: "*", effect: "allow" });
    expect(effectOf(parsed.permissions, "shell", "ls")).toBe("deny");
  });

  it("replaces an inline config that is not a JSON object", () => {
    for (const bad of ["", "not json", "[1,2]", "7"]) {
      expect(rules(readOnlyConfigContent(bad))[0]).toEqual({
        action: "*",
        resource: "*",
        effect: "deny",
      });
    }
  });
});
