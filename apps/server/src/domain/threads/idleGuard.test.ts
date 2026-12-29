import type { ThreadStatus } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aThread } from "@tests/support/entities.js";

import { isAtWork, requireAnswered, requireIdle, type AgentsAtWork } from "./idleGuard.js";

const NO_AGENTS: AgentsAtWork = { count: 0, tasks: [] };

const chat = (status: ThreadStatus) => aThread({ status });
const work = (isBusy: boolean, agents = NO_AGENTS) => ({
  isBusy: () => isBusy,
  agentsAtWork: () => agents,
});
const refusal = (agents: AgentsAtWork, status: ThreadStatus = "idle") => {
  try {
    requireIdle(chat(status), work(true, agents), "moving it");
  } catch (error) {
    return error instanceof Error ? error.message : null;
  }
  return null;
};

describe("what a chat at work refuses", () => {
  it("is nothing once it is idle", () => {
    expect(isAtWork(chat("idle"), work(false))).toBe(false);
    expect(() => requireIdle(chat("idle"), work(false), "moving it")).not.toThrow();
  });

  it("points to the turn that has to stop first", () => {
    expect(isAtWork(chat("running"), work(false))).toBe(true);
    expect(isAtWork(chat("idle"), work(true))).toBe(true);
    expect(refusal(NO_AGENTS, "running")).toBe("Stop the running turn before moving it");
  });

  it("names the agents by what they do, and counts those it does not name", () => {
    expect(refusal({ count: 1, tasks: ["read the\n parser"] }, "waiting")).toBe(
      'An agent of this chat is still at work ("read the parser"). Wait for it, or stop it, before moving it.',
    );
    expect(refusal({ count: 2, tasks: [] })).toBe(
      "2 agents of this chat are still at work. Wait for them, or stop them, before moving it.",
    );
    expect(refusal({ count: 5, tasks: ["a", "b", "c", "d"] })).toContain(
      '("a", "b", "c" and 2 more)',
    );
  });

  it("is to be put away while something in it waits for the owner", () => {
    const putAway = (action: "archiving" | "settling", waiting?: "turn" | "agent") => () =>
      requireAnswered(
        "thread-1",
        {
          turnWaitsForOwner: () => waiting === "turn",
          waitsForOwnerOnly: () => waiting === "agent",
        },
        action,
      );
    expect(putAway("archiving")).not.toThrow();
    expect(putAway("settling")).not.toThrow();
    expect(putAway("archiving", "agent")).not.toThrow();
    expect(putAway("archiving", "turn")).toThrow(
      "This chat waits for your answer. Answer it, or stop the running turn, before archiving it.",
    );
    expect(putAway("settling", "agent")).toThrow(
      "This chat waits for your answer. Answer it, or stop its agents, before settling it.",
    );
  });
});
