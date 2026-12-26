import process from "node:process";

import type { AdapterEvent } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import type { WireObject } from "@/infrastructure/providers/claude/claudeWire.js";
import { compactionNotice } from "@/infrastructure/providers/compactionNotice.js";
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

afterEach(removeTempDirs);

/** What a session says in the middle of a turn when the CLI sends `frames`. */
async function eventsFor(...frames: WireObject[]): Promise<AdapterEvent[]> {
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
  const events: AdapterEvent[] = [];
  const reading = (async () => {
    for await (const event of session.events) events.push(event);
  })();
  await session.startTurn({ text: "go", attachments: [] });
  cli.say(
    { type: "stream_event", parent_tool_use_id: null, event: { type: "message_start" } },
    ...frames,
    { type: "system", subtype: "task_started", task_id: "end-mark" },
  );
  await vi.waitFor(() =>
    expect(events.at(-1)).toMatchObject({ type: "item.updated", item: { id: "end-mark" } }),
  );
  const said = events.slice(events.findIndex(({ type }) => type === "turn.started") + 1, -1);
  await session.close();
  await reading;
  return said.filter(({ type }) => type !== "session.updated");
}

describe("signs of life from Claude", () => {
  const signs = [{ type: "alive" }];

  it("come from hidden thinking and from its notices that it asks again", async () => {
    const tokens = { type: "system", subtype: "thinking_tokens", estimated_tokens: 50 };
    const retry = { type: "system", subtype: "api_retry", attempt: 3, max_retries: 10 };

    expect(await eventsFor(tokens)).toEqual(signs);
    expect(await eventsFor(retry)).toEqual(signs);
    expect(await eventsFor(thinking(""))).toEqual(signs);
    expect(await eventsFor(thinking("Let me see."))).toEqual([
      expect.objectContaining({ type: "item.updated" }),
    ]);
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

it("shows one notice when Claude has shortened the conversation", async () => {
  // The frames around a compaction as Claude Code 2.1.358 sent them.
  const events = await eventsFor(
    { type: "system", subtype: "status", status: "compacting" },
    { type: "system", subtype: "status", status: null, compact_result: "success" },
    {
      type: "system",
      subtype: "compact_boundary",
      uuid: "boundary-1",
      compact_metadata: { trigger: "auto", pre_tokens: 167_000, post_tokens: 9_205 },
    },
    {
      type: "user",
      parent_tool_use_id: null,
      message: { role: "user", content: "This session is being continued from a previous one." },
    },
  );

  expect(events).toEqual([{ type: "item.updated", item: compactionNotice("boundary-1") }]);
});
