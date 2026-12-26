import process from "node:process";

import type { AdapterEvent, McpServerSpec } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { ScriptedClaude } from "@tests/support/scriptedClaude.js";

const bridge: McpServerSpec = {
  name: "chorus-team",
  transport: "http",
  url: "http://127.0.0.1:1/mcp/team/token",
};

describe("Uriel's own team tools on Claude", () => {
  afterEach(removeTempDirs);

  /** Opens a session, starts a turn and has the CLI ask whether it may call each tool. */
  async function askFor(tools: string[], mcpServers?: McpServerSpec[]) {
    const cli = new ScriptedClaude();
    let sequence = 0;
    const adapter = createClaudeAdapter(
      {
        id: "claude-test",
        kind: "claude",
        label: "Claude",
        binaryPath: process.execPath,
        enabled: true,
        lean: false,
        maxConcurrentSessions: 1,
      },
      depsStub({
        dataDir: createTempDir("chorus-claude-"),
        newId: () => `control-${(sequence += 1)}`,
        spawn: () => cli,
      }),
    );
    const session = await adapter.open({
      cwd: createTempDir("chorus-proj-"),
      model: { model: "haiku" },
      mode: "plan",
      ...(mcpServers === undefined ? {} : { mcpServers }),
    });
    const events: AdapterEvent[] = [];
    const reading = (async () => {
      for await (const event of session.events) events.push(event);
    })();
    await session.startTurn({ text: "review it", attachments: [] });
    for (const tool of tools) {
      cli.say({
        type: "control_request",
        request_id: tool,
        request: {
          subtype: "can_use_tool",
          tool_name: tool,
          input: { status: "reading" },
          tool_use_id: `use-${tool}`,
        },
      });
    }
    cli.endTurn("done");
    await vi.waitFor(() => expect(events.at(-2)?.type).toBe("turn.terminal"));
    await session.close();
    await reading;
    const asked = events.flatMap((event) =>
      event.type === "request.opened" ? [event.request.id] : [],
    );
    return { cli, asked };
  }

  it("allows them at once, without asking the owner", async () => {
    const tool = "mcp__chorus-team__report_status";
    const { cli, asked } = await askFor([tool], [bridge]);

    expect(asked).toEqual([]);
    expect(cli.answersTo(tool)).toEqual([
      {
        subtype: "success",
        request_id: tool,
        response: {
          behavior: "allow",
          toolUseID: `use-${tool}`,
          updatedInput: { status: "reading" },
        },
      },
    ]);
  });

  it("still asks for every other tool", async () => {
    const others = [
      "mcp__chorus-team__delete_everything",
      "mcp__chorus-teams__report_status",
      "mcp__other__report_status",
      "report_status",
    ];
    const { cli, asked } = await askFor(others, [bridge]);

    expect(asked).toEqual(others);
    for (const tool of others) expect(cli.answersTo(tool)).toEqual([]);
  });

  it("asks when a session did not get the bridge from Uriel", async () => {
    const tool = "mcp__chorus-team__report_status";

    expect((await askFor([tool])).asked).toEqual([tool]);
    expect((await askFor([tool], [{ ...bridge, name: "other" }])).asked).toEqual([tool]);
  });
});
