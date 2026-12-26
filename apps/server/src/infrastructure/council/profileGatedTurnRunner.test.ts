import type { ModelRef } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type {
  CouncilTurnRequest,
  CouncilTurnResult,
  CouncilTurnRunner,
} from "@/domain/council/councilPorts.js";

import {
  DEFAULT_COUNCIL_TURNS_PER_PROFILE,
  ProfileGatedTurnRunner,
} from "./profileGatedTurnRunner.js";

interface PendingTurn {
  readonly request: CouncilTurnRequest;
  finish(result?: Partial<CouncilTurnResult>): void;
  fail(error: Error): void;
}

/** A runner whose turns stay open until the test finishes them, so a test can count open turns. */
function manualRunner(): { runner: CouncilTurnRunner; started: PendingTurn[] } {
  const started: PendingTurn[] = [];
  const runner: CouncilTurnRunner = {
    runTurn: (request) =>
      new Promise<CouncilTurnResult>((resolve, reject) => {
        started.push({
          request,
          finish: (result = {}) =>
            resolve({ rawText: "ok", inputTokens: 1, outputTokens: 1, threadId: null, ...result }),
          fail: reject,
        });
      }),
  };
  return { runner, started };
}

function turn(profileId: string, seatId: string, signal?: AbortSignal): CouncilTurnRequest {
  const model: ModelRef = { profileId, model: "m" };
  return {
    councilId: "council-1",
    seatId,
    role: "voice",
    projectId: null,
    model,
    prompt: "question",
    ...(signal === undefined ? {} : { signal }),
  };
}

/** Lets the promise queue run, so a turn that can start has started. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe("ProfileGatedTurnRunner", () => {
  it("runs at most the profile's limit of turns at once and starts the rest as places free up", async () => {
    const { runner, started } = manualRunner();
    const gated = new ProfileGatedTurnRunner({ inner: runner, limitFor: () => 2 });

    const results = ["a", "b", "c", "d"].map((seat) => gated.runTurn(turn("p1", seat)));
    await settle();
    expect(started.map((t) => t.request.seatId)).toEqual(["a", "b"]);

    started[0]?.finish();
    await settle();
    expect(started.map((t) => t.request.seatId)).toEqual(["a", "b", "c"]);

    started[1]?.finish();
    started[2]?.finish();
    await settle();
    expect(started.map((t) => t.request.seatId)).toEqual(["a", "b", "c", "d"]);

    started[3]?.finish();
    await expect(Promise.all(results)).resolves.toHaveLength(4);
  });

  it("returns the inner turn's result to the caller", async () => {
    const { runner, started } = manualRunner();
    const gated = new ProfileGatedTurnRunner({ inner: runner, limitFor: () => 1 });

    const result = gated.runTurn(turn("p1", "a"));
    await settle();
    started[0]?.finish({ rawText: "the answer", threadId: "t-1" });

    await expect(result).resolves.toEqual({
      rawText: "the answer",
      inputTokens: 1,
      outputTokens: 1,
      threadId: "t-1",
    });
  });

  it("does not make turns on different profiles wait for each other", async () => {
    const { runner, started } = manualRunner();
    const gated = new ProfileGatedTurnRunner({ inner: runner, limitFor: () => 1 });

    void gated.runTurn(turn("p1", "a"));
    void gated.runTurn(turn("p2", "b"));
    void gated.runTurn(turn("p1", "c"));
    await settle();

    expect(started.map((t) => t.request.seatId)).toEqual(["a", "b"]);
  });

  it("frees the place when a turn fails, and still runs the turn that was waiting", async () => {
    const { runner, started } = manualRunner();
    const gated = new ProfileGatedTurnRunner({ inner: runner, limitFor: () => 1 });

    const first = gated.runTurn(turn("p1", "a"));
    const second = gated.runTurn(turn("p1", "b"));
    await settle();
    expect(started).toHaveLength(1);

    started[0]?.fail(new Error("provider down"));
    await expect(first).rejects.toThrow("provider down");
    await settle();
    expect(started.map((t) => t.request.seatId)).toEqual(["a", "b"]);

    started[1]?.finish();
    await expect(second).resolves.toMatchObject({ rawText: "ok" });
  });

  it("drops a waiting turn that is cancelled without running it or using a place", async () => {
    const { runner, started } = manualRunner();
    const gated = new ProfileGatedTurnRunner({ inner: runner, limitFor: () => 1 });
    const controller = new AbortController();

    const first = gated.runTurn(turn("p1", "a"));
    const waiting = gated.runTurn(turn("p1", "b", controller.signal));
    const last = gated.runTurn(turn("p1", "c"));
    await settle();

    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });

    started[0]?.finish();
    await expect(first).resolves.toBeDefined();
    await settle();
    expect(started.map((t) => t.request.seatId)).toEqual(["a", "c"]);

    started[1]?.finish();
    await expect(last).resolves.toBeDefined();
  });

  it("refuses a turn whose signal was already cancelled, without touching the runner", async () => {
    const { runner, started } = manualRunner();
    const gated = new ProfileGatedTurnRunner({ inner: runner, limitFor: () => 1 });
    const controller = new AbortController();
    controller.abort();

    await expect(gated.runTurn(turn("p1", "a", controller.signal))).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(started).toHaveLength(0);
  });

  it("reads the limit again each time, so raising it lets waiting turns in", async () => {
    const { runner, started } = manualRunner();
    let limit = 1;
    const gated = new ProfileGatedTurnRunner({ inner: runner, limitFor: () => limit });

    void gated.runTurn(turn("p1", "a"));
    void gated.runTurn(turn("p1", "b"));
    void gated.runTurn(turn("p1", "c"));
    await settle();
    expect(started).toHaveLength(1);

    limit = 3;
    started[0]?.finish();
    await settle();

    expect(started.map((t) => t.request.seatId)).toEqual(["a", "b", "c"]);
  });

  it("uses the default limit when the profile gives none that makes sense", async () => {
    const { runner, started } = manualRunner();
    const gated = new ProfileGatedTurnRunner({ inner: runner, limitFor: () => 0 });

    for (const seat of ["a", "b", "c", "d"]) void gated.runTurn(turn("p1", seat));
    await settle();

    expect(DEFAULT_COUNCIL_TURNS_PER_PROFILE).toBe(2);
    expect(started).toHaveLength(DEFAULT_COUNCIL_TURNS_PER_PROFILE);
  });
});

describe("ProfileGatedTurnRunner.canResume", () => {
  const model: ModelRef = { profileId: "p", model: "m" };
  const gated = (inner: CouncilTurnRunner) =>
    new ProfileGatedTurnRunner({ inner, limitFor: () => 1 });

  it("answers what the wrapped runner answers", () => {
    const { runner } = manualRunner();

    expect(gated({ ...runner, canResume: () => true }).canResume(model)).toBe(true);
    expect(gated({ ...runner, canResume: () => false }).canResume(model)).toBe(false);
  });

  it("says no when the wrapped runner does not say", () => {
    expect(gated(manualRunner().runner).canResume(model)).toBe(false);
  });
});
