import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ValidationError, type PermissionMode } from "@chorus/core";

import {
  parseScenarios,
  type ReplayScenario,
  type ReplayStep,
} from "@/infrastructure/providers/replay/scenarios.js";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

import {
  closeAndDrain,
  latestItems,
  openHarness,
  outputDeltas,
  removeWorkspaces,
  requestsOpened,
  type Harness,
} from "./replayHarness.js";

afterEach(() => {
  removeWorkspaces();
});

function scenario(id: string, match: string, steps: ReplayStep[]): ReplayScenario {
  return { id, title: id, match, steps };
}

const TESTS_COMMAND = scenario("tests", "^run tests$", [
  { type: "command", command: "pnpm test", output: "ok\n", exitCode: 0 },
  { type: "text", text: "done" },
]);

const LINT_COMMAND = scenario("lint", "^run lint$", [
  { type: "command", command: "pnpm lint", output: "clean\n", exitCode: 0 },
]);

const QUESTION = scenario("question", "^ask$", [
  {
    type: "question",
    title: "Where should it go?",
    questions: [
      {
        id: "target",
        prompt: "Pick a target",
        choices: ["docs", "src"],
        multiSelect: false,
        allowFreeText: false,
      },
    ],
  },
  { type: "text", text: "answered" },
]);

const WRITE_AND_RUN = scenario("write-and-run", "^write and run$", [
  { type: "command", command: "pnpm test", output: "ok\n", exitCode: 0 },
  { type: "file_change", path: "edited.txt", content: "new content\n" },
  { type: "text", text: "all done" },
]);

const WRITE_THEN_BUILD = scenario("write-then-build", "^write then build$", [
  { type: "file_change", path: "auto.txt", content: "auto\n" },
  { type: "command", command: "pnpm build", output: "built\n", exitCode: 0 },
]);

const WRITE_ONLY = scenario("write-only", "^write it$", [
  { type: "file_change", path: "plan-note.txt", content: "note\n" },
]);

const PLAN_WORK = scenario("plan-work", "^plan work$", [
  { type: "command", command: "pnpm test", output: "never\n", exitCode: 0 },
  { type: "file_change", path: "plan-note.txt", content: "never\n" },
  { type: "text", text: "the plan is ready" },
]);

describe("approvals and permission modes", () => {
  it("runs a command after the user allows it once", async () => {
    const harness = await openHarness({
      mode: "ask",
      policy: "allow",
      adapter: { scenarios: [TESTS_COMMAND] },
    });
    await harness.session.startTurn({ text: "run tests", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    const command = latestItems(harness.tap.events).find((item) => item.type === "command");
    expect(command).toMatchObject({ status: "completed", exitCode: 0, outputPreview: "ok\n" });
    expect(outputDeltas(harness.tap.events)).toEqual(["ok\n"]);
    expect(requestsOpened(harness.tap.events)).toHaveLength(1);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
    expect(harness.responder?.errors ?? []).toEqual([]);
  });

  it("declines a command the user rejects and continues with the next step", async () => {
    const harness = await openHarness({
      mode: "ask",
      policy: "reject",
      adapter: { scenarios: [TESTS_COMMAND] },
    });
    await harness.session.startTurn({ text: "run tests", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    const items = latestItems(harness.tap.events);
    expect(items.find((item) => item.type === "command")).toMatchObject({ status: "declined" });
    expect(outputDeltas(harness.tap.events)).toEqual([]);
    expect(items.find((item) => item.type === "assistant_message")).toMatchObject({
      status: "completed",
      text: "done",
    });
    expect(harness.tap.terminals()[0]).toMatchObject({ status: "completed" });
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("remembers an allow_always decision for the same command for the rest of the session", async () => {
    const harness = await openHarness({
      mode: "ask",
      policy: "allow_always",
      adapter: { scenarios: [TESTS_COMMAND, LINT_COMMAND] },
    });
    await harness.session.startTurn({ text: "run tests", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await harness.session.startTurn({ text: "run tests", attachments: [] });
    await harness.tap.waitForTerminals(2);
    await harness.session.startTurn({ text: "run lint", attachments: [] });
    await harness.tap.waitForTerminals(3);
    await closeAndDrain(harness);

    const details = requestsOpened(harness.tap.events).map((event) =>
      event.type === "request.opened" && event.request.kind === "approval"
        ? event.request.detail
        : "",
    );
    expect(details).toEqual(["pnpm test", "pnpm lint"]);
    expect(sessionContractViolations(harness.tap.events, { turns: 3 })).toEqual([]);
  });

  it("answers a question and completes its request marker", async () => {
    const harness = await openHarness({
      mode: "ask",
      policy: "allow",
      adapter: { scenarios: [QUESTION] },
    });
    await harness.session.startTurn({ text: "ask", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    const opened = requestsOpened(harness.tap.events)[0];
    expect(opened).toMatchObject({ type: "request.opened", request: { kind: "question" } });
    expect(harness.tap.events.filter((event) => event.type === "request.resolved")).toEqual([
      expect.objectContaining({ type: "request.resolved", outcome: "answered" }),
    ]);
    expect(latestItems(harness.tap.events).find((item) => item.type === "request")).toMatchObject({
      status: "completed",
    });
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("declines commands and file changes in plan mode with notices and writes nothing", async () => {
    const harness = await openHarness({ mode: "plan", adapter: { scenarios: [PLAN_WORK] } });
    await harness.session.startTurn({ text: "plan work", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    const items = latestItems(harness.tap.events);
    expect(
      items
        .filter((item) => item.status === "declined")
        .map((item) => item.type)
        .sort(),
    ).toEqual(["command", "file_change"]);
    expect(items.filter((item) => item.type === "notice")).toHaveLength(2);
    expect(requestsOpened(harness.tap.events)).toEqual([]);
    expect(existsSync(join(harness.cwd, "plan-note.txt"))).toBe(false);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("runs edits without asking but still asks before a command", async () => {
    const harness = await openHarness({
      mode: "edits",
      policy: "reject",
      adapter: { scenarios: [WRITE_AND_RUN] },
    });
    await harness.session.startTurn({ text: "write and run", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    const opened = requestsOpened(harness.tap.events);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ request: { kind: "approval", subject: "command" } });
    const items = latestItems(harness.tap.events);
    expect(items.find((item) => item.type === "command")).toMatchObject({ status: "declined" });
    expect(items.find((item) => item.type === "file_change")).toMatchObject({
      status: "completed",
    });
    expect(readFileSync(join(harness.cwd, "edited.txt"), "utf8")).toBe("new content\n");
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it.each<PermissionMode>(["auto", "full"])(
    "never asks in %s mode: approval comes from the permission mode alone",
    async (mode) => {
      const harness = await openHarness({
        mode,
        policy: "reject",
        adapter: { scenarios: [WRITE_THEN_BUILD] },
      });
      await harness.session.startTurn({ text: "write then build", attachments: [] });
      await harness.tap.waitForTerminals(1);
      await closeAndDrain(harness);

      expect(requestsOpened(harness.tap.events)).toEqual([]);
      const items = latestItems(harness.tap.events);
      expect(items.filter((item) => item.status === "completed")).toHaveLength(2);
      expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
    },
  );

  it.each([
    ["command", { type: "command", command: "pnpm test", output: "ok\n", exitCode: 0 }],
    ["file_change", { type: "file_change", path: "a.txt", content: "a\n" }],
  ])("rejects a scenario whose %s step still carries needsApproval", (_type, step) => {
    const legacy: unknown = {
      id: "legacy",
      title: "Legacy",
      match: "^legacy$",
      steps: [{ ...step, needsApproval: true }],
    };

    expect(() => parseScenarios([legacy])).toThrow(ValidationError);
    expect(() => parseScenarios([legacy])).toThrow(/needsApproval is no longer supported/);
  });

  it("applies a mode change to the next turn only", async () => {
    const harness = await openHarness({ mode: "plan", adapter: { scenarios: [WRITE_ONLY] } });
    await harness.session.startTurn({ text: "write it", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await harness.session.setMode("full");
    await harness.session.startTurn({ text: "write it", attachments: [] });
    await harness.tap.waitForTerminals(2);
    await closeAndDrain(harness);

    const fileItems = harness.tap.events.flatMap((event) =>
      event.type === "item.updated" && event.item.type === "file_change" ? [event.item.status] : [],
    );
    expect(fileItems).toEqual(["declined", "running", "completed"]);
    expect(readFileSync(join(harness.cwd, "plan-note.txt"), "utf8")).toBe("note\n");
    expect(sessionContractViolations(harness.tap.events, { turns: 2 })).toEqual([]);
  });
});

async function startAndWaitForRequest(harness: Harness, text: string): Promise<string> {
  await harness.session.startTurn({ text, attachments: [] });
  const event = await harness.tap.waitForEvent((candidate) => candidate.type === "request.opened");
  if (event.type !== "request.opened") throw new Error("expected request.opened");
  return event.request.id;
}

describe("answering requests by hand", () => {
  it("rejects decisions that do not fit the request and keeps it open", async () => {
    const harness = await openHarness({
      mode: "ask",
      adapter: { scenarios: [TESTS_COMMAND] },
    });
    const requestId = await startAndWaitForRequest(harness, "run tests");

    await expect(
      harness.session.respond("no-such-request", { type: "option", optionId: "allow_once" }),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      harness.session.respond(requestId, { type: "answers", answers: {} }),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      harness.session.respond(requestId, { type: "option", optionId: "not-offered" }),
    ).rejects.toMatchObject({ code: "validation" });

    await harness.session.respond(requestId, { type: "option", optionId: "allow_once" });
    await harness.tap.waitForTerminals(1);
    await expect(
      harness.session.respond(requestId, { type: "option", optionId: "allow_once" }),
    ).rejects.toMatchObject({ code: "validation" });
    await closeAndDrain(harness);

    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("rejects an answer for a question that does not exist", async () => {
    const harness = await openHarness({
      mode: "ask",
      adapter: { scenarios: [QUESTION] },
    });
    const requestId = await startAndWaitForRequest(harness, "ask");

    await expect(
      harness.session.respond(requestId, { type: "answers", answers: { unknown: "x" } }),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      harness.session.respond(requestId, { type: "option", optionId: "allow_once" }),
    ).rejects.toMatchObject({ code: "validation" });
    await harness.session.respond(requestId, { type: "answers", answers: { target: "src" } });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });
});

describe("declining requests with a decline decision", () => {
  it("declines an approval and carries on with the next step", async () => {
    const harness = await openHarness({
      mode: "ask",
      adapter: { scenarios: [TESTS_COMMAND] },
    });
    const requestId = await startAndWaitForRequest(harness, "run tests");
    await harness.session.respond(requestId, { type: "decline" });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    const items = latestItems(harness.tap.events);
    expect(items.find((item) => item.type === "command")).toMatchObject({ status: "declined" });
    expect(harness.tap.events.filter((event) => event.type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId, outcome: "answered" },
    ]);
    expect(outputDeltas(harness.tap.events)).toEqual([]);
    expect(items.find((item) => item.type === "assistant_message")).toMatchObject({ text: "done" });
    expect(harness.tap.terminals()[0]).toMatchObject({ status: "completed" });
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("declines a question and carries on with the next step", async () => {
    const harness = await openHarness({
      mode: "ask",
      adapter: { scenarios: [QUESTION] },
    });
    const requestId = await startAndWaitForRequest(harness, "ask");
    await harness.session.respond(requestId, { type: "decline" });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    const items = latestItems(harness.tap.events);
    expect(items.find((item) => item.type === "request")).toMatchObject({ status: "declined" });
    expect(items.find((item) => item.type === "assistant_message")).toMatchObject({
      text: "answered",
    });
    expect(harness.tap.events.filter((event) => event.type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId, outcome: "answered" },
    ]);
    expect(harness.tap.terminals()[0]).toMatchObject({ status: "completed" });
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });
});
