import process from "node:process";

import type { AdapterEvent } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import type { WireObject } from "@/infrastructure/providers/claude/claudeWire.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { ScriptedClaude } from "@tests/support/scriptedClaude.js";

const thinking = (text: string): WireObject => ({
  type: "stream_event",
  parent_tool_use_id: null,
  event: {
    type: "content_block_delta",
    index: 0,
    delta: { type: "thinking_delta", thinking: text },
  },
});

describe("signs of life from Claude", () => {
  afterEach(removeTempDirs);

  /** What the session says between the start of a turn and its end when the CLI sends `frames`. */
  async function eventsFor(...frames: WireObject[]): Promise<AdapterEvent["type"][]> {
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
      mode: "ask",
    });
    const types: AdapterEvent["type"][] = [];
    const reading = (async () => {
      for await (const event of session.events) types.push(event.type);
    })();
    await session.startTurn({ text: "go", attachments: [] });
    cli.say(
      { type: "stream_event", parent_tool_use_id: null, event: { type: "message_start" } },
      ...frames,
      { type: "system", subtype: "task_started", task_id: "end-mark" },
    );
    await vi.waitFor(() => expect(types.at(-1)).toBe("item.updated"));
    const said = types.slice(types.indexOf("turn.started") + 1, -1);
    await session.close();
    await reading;
    return said.filter((type) => type !== "session.updated");
  }

  it("come from hidden thinking and from its notices that it asks again", async () => {
    const tokens = { type: "system", subtype: "thinking_tokens", estimated_tokens: 50 };
    const retry = { type: "system", subtype: "api_retry", attempt: 3, max_retries: 10 };

    expect(await eventsFor(tokens)).toEqual(["alive"]);
    expect(await eventsFor(retry)).toEqual(["alive"]);
    expect(await eventsFor(thinking(""))).toEqual(["alive"]);
    expect(await eventsFor(thinking("Let me see."))).toEqual(["item.updated"]);
  });

  it("do not come from frames that a stuck CLI sends too", async () => {
    expect(
      await eventsFor(
        { type: "system", subtype: "status", status: "requesting" },
        { type: "keep_alive" },
        { type: "stream_event", parent_tool_use_id: null, event: { type: "ping" } },
      ),
    ).toEqual([]);
  });
});
