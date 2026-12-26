import { afterEach, describe, expect, it, vi } from "vitest";

import { ValidationError, type ProviderSession } from "@chorus/core";

import { createAcpAdapter } from "@/infrastructure/providers/acp/acpAdapter.js";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

import {
  EventLog,
  agyProfile,
  agySpawn,
  createHarness,
  exitCodes,
  openOptions,
  promptTexts,
  type Harness,
  type HarnessOptions,
} from "./harness.js";

vi.setConfig({ testTimeout: 30_000 });

const harnesses: Harness[] = [];

function start(options: HarnessOptions): Harness {
  const harness = createHarness(options);
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.cleanup();
});

async function open(
  harness: Harness,
  options = openOptions(),
): Promise<{ session: ProviderSession; log: EventLog }> {
  const session = await createAcpAdapter(agyProfile(), harness.deps).open(options);
  return { session, log: new EventLog(session) };
}

async function finish(harness: Harness, session: ProviderSession, log: EventLog): Promise<void> {
  await session.close();
  await log.ended;
  expect(await exitCodes(harness)).toEqual(harness.processes.map(() => 0));
}

describe("agy over ACP: permission round trip", () => {
  it("shows a file write without asking under request-review, then asks for a command", async () => {
    const harness = start({
      transcripts: ["permission-roundtrip"],
      spawns: [agySpawn("request-review")],
    });
    const { session, log } = await open(harness, openOptions({ mode: "edits" }));
    const [writePrompt, commandPrompt] = promptTexts("permission-roundtrip");

    await session.startTurn({ text: writePrompt ?? "", attachments: [] });
    expect(await log.terminal(1)).toMatchObject({ status: "completed" });
    expect(log.of("request.opened")).toHaveLength(0);
    const change = log.items().find((item) => item.type === "file_change");
    expect(change).toMatchObject({ status: "completed" });
    expect(change?.type === "file_change" ? change.changes : []).toEqual([
      {
        path: "C:\\lab\\agy\\hello.txt",
        kind: "add",
        diff:
          "--- /dev/null\n+++ b/C:/lab/agy/hello.txt\n@@ -0,0 +1,1 @@\n+hi\n" +
          "\\ No newline at end of file\n",
      },
    ]);

    await session.startTurn({ text: commandPrompt ?? "", attachments: [] });
    const opened = await log.waitFor((event) => event.type === "request.opened");
    if (opened.type !== "request.opened" || opened.request.kind !== "approval") {
      throw new Error("expected an approval");
    }
    expect(opened.request).toMatchObject({
      subject: "command",
      title: "node --version",
      detail: "node --version",
      options: [
        { id: "allow", label: "Allow", kind: "allow_once" },
        { id: "deny", label: "Deny", kind: "reject_once" },
      ],
    });
    await session.respond(opened.request.id, { type: "option", optionId: "allow" });
    expect(await log.terminal(2)).toMatchObject({ status: "completed" });

    const resolved = log.of("request.resolved");
    expect(resolved).toEqual([
      { type: "request.resolved", requestId: opened.request.id, outcome: "answered" },
    ]);
    const command = log.items().find((item) => item.type === "command");
    expect(command).toMatchObject({
      command: "node --version",
      status: "completed",
      exitCode: 0,
    });
    expect(command?.type === "command" ? command.outputPreview : "").toContain("v24.17.0");
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 2 })).toEqual([]);
  });

  it("rejects an answer to a request that is not open", async () => {
    const harness = start({ transcripts: ["init-session-new"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(
      harness,
      openOptions({ model: { model: "gemini-4-neon", effort: "high" } }),
    );
    await expect(session.respond("no-such-request", { type: "decline" })).rejects.toThrow(
      ValidationError,
    );
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });
});

describe("agy over ACP: rejecting under strict", () => {
  it("declines a file write and a command, and the tool calls fail", async () => {
    const harness = start({
      transcripts: ["permission-reject-strict"],
      spawns: [agySpawn("strict")],
    });
    const { session, log } = await open(harness, openOptions({ mode: "ask" }));
    const [writePrompt, commandPrompt] = promptTexts("permission-reject-strict");

    await session.startTurn({ text: writePrompt ?? "", attachments: [] });
    const first = await log.waitFor((event) => event.type === "request.opened");
    if (first.type !== "request.opened") throw new Error("unreachable");
    expect(first.request).toMatchObject({ kind: "approval", subject: "file_change" });
    await session.respond(first.request.id, { type: "decline" });
    expect(await log.terminal(1)).toMatchObject({ status: "completed" });

    await session.startTurn({ text: commandPrompt ?? "", attachments: [] });
    const second = await log.waitFor((event) => event.type === "request.opened", {
      from: log.events.length - 1,
    });
    if (second.type !== "request.opened") throw new Error("unreachable");
    await session.respond(second.request.id, { type: "option", optionId: "deny" });
    expect(await log.terminal(2)).toMatchObject({ status: "completed" });

    const statuses = log
      .items()
      .flatMap((item) => (item.type === "assistant_message" ? [] : [item.status]));
    expect(statuses).toEqual(["failed", "failed"]);
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 2 })).toEqual([]);
  });
});

describe("agy over ACP: cancel mid-turn", () => {
  it("interrupts a stream, a pending permission, and keeps the session usable", async () => {
    const harness = start({ transcripts: ["cancel-midturn"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(harness, openOptions({ mode: "ask" }));
    const [streamPrompt, commandPrompt, okPrompt] = promptTexts("cancel-midturn");

    await session.startTurn({ text: streamPrompt ?? "", attachments: [] });
    await log.waitFor(
      (event) => event.type === "item.updated" && event.item.type === "assistant_message",
    );
    await session.interrupt();
    expect(await log.terminal(1)).toMatchObject({ status: "interrupted", sessionReusable: true });
    const streamed = log.items().find((item) => item.type === "assistant_message");
    expect(streamed).toMatchObject({ streaming: false, status: "interrupted" });

    await session.startTurn({ text: commandPrompt ?? "", attachments: [] });
    const opened = await log.waitFor((event) => event.type === "request.opened");
    if (opened.type !== "request.opened") throw new Error("unreachable");
    await session.interrupt();
    expect(await log.terminal(2)).toMatchObject({ status: "interrupted" });
    expect(log.of("request.resolved")).toEqual([
      { type: "request.resolved", requestId: opened.request.id, outcome: "cancelled" },
    ]);
    await expect(
      session.respond(opened.request.id, { type: "option", optionId: "allow" }),
    ).rejects.toThrow(/already resolved/);

    await session.startTurn({ text: okPrompt ?? "", attachments: [] });
    expect((await log.terminal(3)).status).toBe("completed");
    const reply = log
      .items()
      .filter((item) => item.type === "assistant_message")
      .at(-1);
    expect(reply).toMatchObject({ text: "OK" });
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 3 })).toEqual([]);
  });

  it("does nothing when interrupted with no turn running", async () => {
    const harness = start({ transcripts: ["init-session-new"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(
      harness,
      openOptions({ model: { model: "gemini-4-neon", effort: "high" } }),
    );
    await session.interrupt();
    await finish(harness, session, log);
    expect(log.of("turn.terminal")).toHaveLength(0);
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });

  it("ends interrupted when the agent answers end_turn after cancel, keeping completed items", async () => {
    const harness = start({
      transcripts: ["cancel-answers-end-turn"],
      spawns: [agySpawn("strict")],
    });
    const { session, log } = await open(
      harness,
      openOptions({ model: { model: "gemini-4-hydrogen", effort: "low" } }),
    );
    const [prompt] = promptTexts("cancel-answers-end-turn");

    await session.startTurn({ text: prompt ?? "", attachments: [] });
    await log.waitFor(
      (event) => event.type === "item.updated" && event.item.type === "assistant_message",
    );
    await session.interrupt();
    const terminal = await log.terminal();

    expect(terminal).toMatchObject({ status: "interrupted", sessionReusable: true });
    expect(log.items().find((item) => item.type === "file_change")).toMatchObject({
      status: "completed",
    });
    expect(log.items().find((item) => item.type === "command")).toMatchObject({
      status: "interrupted",
    });
    expect(log.items().find((item) => item.type === "assistant_message")).toMatchObject({
      status: "interrupted",
      streaming: false,
    });
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });
});
