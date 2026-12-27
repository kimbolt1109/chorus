import type { ThreadItem, ThreadStatus, TurnItem } from "@chorus/core";
import { expect, it } from "vitest";

import { canStop, hasAgentsAtWork } from "./canStop";

it("offers Stop while an agent works or waits for an answer, and at no other time", () => {
  const states: Record<ThreadStatus, boolean> = {
    starting: true,
    running: true,
    waiting: true,
    idle: false,
    stopped: false,
    error: false,
  };
  for (const [status, expected] of Object.entries(states)) {
    expect(canStop(status as ThreadStatus), status).toBe(expected);
  }
  expect(canStop(undefined)).toBe(false);
});

it("offers Stop in an idle chat too while agents of it go on", () => {
  expect(canStop("idle", true)).toBe(true);
  expect(canStop(undefined, true)).toBe(false);
});

it("takes the server's word for whether agents are at work", () => {
  const running: ThreadItem = {
    runId: "run-1",
    item: { id: "a", type: "subagent", status: "running", name: "Explore", description: "" },
  };
  expect(hasAgentsAtWork({ agentsAtWork: 1 }, [])).toBe(true);
  expect(hasAgentsAtWork({ agentsAtWork: 0 }, [running])).toBe(false);
});

it("takes an agent for one at work until its item ends when the server does not say", () => {
  const agent = (status: TurnItem["status"]): ThreadItem => ({
    runId: "run-1",
    item: { id: "a", type: "subagent", status, name: "Explore", description: "read the parser" },
  });
  const command: ThreadItem = {
    runId: "run-1",
    item: {
      id: "c",
      type: "command",
      status: "running",
      command: "pnpm dev",
      outputTruncated: false,
    },
  };
  expect(hasAgentsAtWork({}, [command, agent("completed"), agent("running")])).toBe(true);
  expect(hasAgentsAtWork({}, [command, agent("completed"), agent("interrupted")])).toBe(false);
  expect(hasAgentsAtWork(null, undefined)).toBe(false);
});
