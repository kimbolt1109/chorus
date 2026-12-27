import type { TeamEvent } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { stripAnsi } from "@/ui/ansi.js";

import { createTeamsScreen } from "./teams.js";
import { fakeHost } from "./testHost.js";

const RUN = {
  id: "run-1",
  projectId: "p1",
  goal: "Add the ledger",
  status: "running",
  plan: null,
  feedback: [],
  options: {
    conductor: { profileId: "claude-default", model: "opus-5" },
    maxParallel: 2,
    reviewersPerTask: 1,
  },
  conductorThreadId: null,
  baseRef: "main",
  baseBranch: "main",
  integrationBranch: "team/ledger",
  summary: null,
  failure: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

/** The team screen on a run without messages, and a way to send it events of that run. */
async function openRun() {
  const fake = fakeHost({
    answers: {},
    state: {
      shell: { projects: [], threads: [], teamRuns: [RUN as never], providers: [] },
    },
  });
  let send: (event: TeamEvent) => void = () => undefined;
  fake.host.client.subscribe = ((
    _topic: unknown,
    handlers: Record<string, (v: unknown) => void>,
  ) => {
    handlers.onSnapshot!({ run: RUN, tasks: [], messages: [] });
    send = (event) => handlers.onEvent!(event);
    return () => undefined;
  }) as never;
  const screen = createTeamsScreen(fake.host);
  await screen.enter();
  screen.view(140, 40);
  const shown = () => {
    const view = [screen.view(140, 40)].flat(3).map((line) => stripAnsi(String(line)));
    return view.join("\n");
  };
  return { send: (event: TeamEvent) => send(event), shown };
}

const said = (id: string, second: number, text: string, deliveredTo?: string[]): TeamEvent => ({
  type: "message.added",
  message: {
    id,
    runId: "run-1",
    from: { role: "user", label: "User", threadId: null },
    to: "all",
    text,
    at: `2026-12-01T10:00:0${second}.000Z`,
    ...(deliveredTo === undefined ? {} : { deliveredTo }),
  },
});

describe("the recent messages of a run", () => {
  it("hold a message once, however often it is sent again as agents are given it", async () => {
    const { send, shown } = await openRun();
    send(said("m1", 1, "Worker started"));
    send(said("m2", 2, "Use tabs, not spaces", []));
    for (const deliveredTo of [["a"], ["a", "b"], ["a", "b", "c"], ["a", "b", "c", "d"]]) {
      send(said("m2", 2, "Use tabs, not spaces", deliveredTo));
    }

    expect(shown().split("Use tabs, not spaces")).toHaveLength(2);
    expect(shown()).toContain("Worker started");
  });
});
