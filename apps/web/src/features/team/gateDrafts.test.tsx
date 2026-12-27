import type { ClientFrame, TeamRun } from "@chorus/core";
import { act, cleanup, fireEvent, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useShortcut } from "@/features/palette/useShortcut";

import { makeSnapshot, mountTeam } from "./team.fixtures";

type Request = Extract<ClientFrame, { t: "req" }>;

const TEXT = "Before you merge: keep the old column, billing still reads it";

/** The open team page, whose run changes when the test says so. */
function openRun(status: TeamRun["status"]) {
  const snapshot = makeSnapshot(status);
  const rig = mountTeam(snapshot);
  const topic = rig.frames.find((frame) => frame.t === "sub" && frame.topic.kind !== "shell");
  if (topic?.t !== "sub") throw new Error("the page follows no run");
  let seq = 1;
  return {
    ...rig,
    become(next: TeamRun["status"]) {
      seq += 1;
      const event = { type: "team.upserted", run: { ...snapshot.run, status: next } };
      act(() => rig.socket().receive({ t: "ev", sub: topic.id, seq, event }));
    },
    requests: () => rig.frames.filter((frame): frame is Request => frame.t === "req"),
    answerLast(result: unknown) {
      const { id } = rig.frame("req");
      return act(async () => rig.socket().receive({ t: "res", id, ok: true, result }));
    },
  };
}

/** Presses a key where the focus is, as a keyboard does. */
const press = (key: string, more: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });

const pressModEnter = () => press("Enter", { ctrlKey: true });

const teamBox = () => screen.getByLabelText<HTMLTextAreaElement>("Message the team");
const feedbackBox = () => screen.getByLabelText<HTMLTextAreaElement>("Feedback for the conductor");

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("a message to the team while a gate opens", () => {
  it("becomes feedback at the final gate, and its send key merges nothing", async () => {
    const run = openRun("running");
    await run.user.type(teamBox(), TEXT);
    run.become("awaiting_final_approval");

    expect(feedbackBox().value).toBe(TEXT);
    expect(document.activeElement).toBe(feedbackBox());
    expect(feedbackBox().selectionStart).toBe(TEXT.length);
    pressModEnter();
    expect(run.requests()).toEqual([]);

    await run.user.click(screen.getByRole("button", { name: "Send feedback" }));
    expect(run.requests().at(-1)).toMatchObject({
      method: "teams.feedback",
      params: { text: TEXT },
    });
    await run.answerLast({ ok: true });
    run.become("running");
    expect(teamBox().value).toBe("");
  });

  it("becomes feedback at the plan gate, and its send key approves nothing", async () => {
    const run = openRun("planning");
    await run.user.type(teamBox(), TEXT);
    run.become("awaiting_plan_approval");

    expect(feedbackBox().value).toBe(TEXT);
    expect(document.activeElement).toBe(feedbackBox());
    pressModEnter();
    act(() => feedbackBox().blur());
    pressModEnter();
    expect(run.requests()).toEqual([]);
    const approve = screen.getByRole("button", { name: /Approve plan/ });
    expect(approve.getAttribute("aria-keyshortcuts")).toBeNull();
  });

  it("is still in the box, for the same agent, when the run works again", async () => {
    const run = openRun("running");
    await run.user.selectOptions(screen.getByLabelText("Recipient"), "th-w1");
    await run.user.type(teamBox(), TEXT);
    run.become("awaiting_final_approval");
    run.become("running");

    expect(teamBox().value).toBe(TEXT);
    await run.user.click(screen.getByRole("button", { name: "Send" }));
    expect(run.requests().at(-1)?.params).toEqual({ runId: "run-1", to: "th-w1", text: TEXT });
  });

  it("leaves the focus alone when the owner is in another field", async () => {
    const run = openRun("running");
    await run.user.type(teamBox(), TEXT);
    const elsewhere = document.body.appendChild(document.createElement("input"));
    elsewhere.focus();
    run.become("awaiting_final_approval");

    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it.each([
    ["merges", "running", "awaiting_final_approval", "teams.finish"],
    ["approves", "planning", "awaiting_plan_approval", "teams.approvePlan"],
  ] as const)(
    "%s nothing when the box was still empty and the words went nowhere",
    (_, working, gate, method) => {
      vi.useFakeTimers({ toFake: ["performance"] });
      // The app around the page always has shortcuts of its own.
      renderHook(() => useShortcut("F9", () => undefined));
      try {
        const run = openRun(working);
        act(() => teamBox().focus());
        vi.advanceTimersByTime(60_000);
        run.become(gate);
        expect(document.activeElement).toBe(document.body);
        for (const key of "keep it") {
          vi.advanceTimersByTime(400);
          press(key);
        }
        pressModEnter();
        expect(run.requests()).toEqual([]);

        vi.advanceTimersByTime(5_000);
        pressModEnter();
        expect(run.requests().at(-1)?.method).toBe(method);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
