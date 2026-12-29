import type { TeamEvent } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { CLAUDE, heldAnswer, openWorkbench } from "@/app/workbench.fixtures.js";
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

describe("the runs in the list", () => {
  const second = { ...RUN, id: "run-2", goal: "Fix the import" };

  async function openTwo() {
    const app = await openWorkbench({
      shell: { teamRuns: [RUN as never, second as never] },
    });
    const show = (...teamRuns: object[]) =>
      app.push("shell", { ...app.workbench.state().shell, teamRuns });
    await app.type("/teams");
    await app.press("return");
    app.screen();
    return { app, show };
  }

  it("show the status they have now, and the keys go by it", async () => {
    const { app, show } = await openTwo();
    show({ ...RUN, status: "awaiting_final_approval" }, second);
    expect(app.screen()).toContain("Status: awaiting_final_approval");
    await app.type("f");
    expect(app.workbench.state().modal).toMatchObject({ kind: "form", command: "finish" });
    await app.press("escape");

    show({ ...RUN, status: "failed" }, second);
    await app.type("u");
    expect(app.sent("teams.resume")).toEqual([{ runId: "run-1" }]);
  });

  it("keep the selection when a newer run comes on top", async () => {
    const { app, show } = await openTwo();
    await app.press("down");
    show({ ...RUN, id: "run-3", goal: "Newest" }, RUN, second);
    await app.type("c");
    app.clock.now += 1_000;
    await app.press("return");
    expect(app.sent("teams.cancel")).toEqual([{ runId: "run-2" }]);
  });
});

describe("the tasks of the selected run", () => {
  const snapshot = {
    run: RUN,
    tasks: [
      {
        id: "t1",
        status: "running",
        planned: { title: "Store entries" },
        assignee: null,
        result: null,
      },
    ],
    messages: [],
  };

  it("are shown again when the section is opened a second time", async () => {
    const app = await openWorkbench({ shell: { teamRuns: [RUN as never] } });
    const visit = async () => {
      await app.type("/teams");
      await app.press("return");
      app.screen();
      app.push("team", snapshot);
      expect(app.screen()).toContain("Store entries");
      await app.press("escape");
      expect(app.following("team")).toBe(0);
    };
    await visit();
    await visit();
  });

  it.each([
    { key: "a", status: "awaiting_plan_approval", method: "teams.approvePlan" },
    { key: "u", status: "failed", method: "teams.resume" },
  ])("are not followed again when $key is answered after Esc", async ({ key, status, method }) => {
    const reply = heldAnswer<object>();
    const app = await openWorkbench({
      shell: { teamRuns: [{ ...RUN, status } as never] },
      answer: (asked) => (asked === method ? reply.promise : undefined),
    });
    await app.type("/teams");
    await app.press("return");
    void app.tap(key, { sequence: key });
    await app.settle();
    expect(app.sent(method)).toHaveLength(1);
    await app.press("escape");
    reply.give({});
    await app.settle();
    expect(app.following("team")).toBe(0);
  });

  it("are those of one run at a time", async () => {
    const second = { ...RUN, id: "run-2", goal: "Fix the import" };
    const app = await openWorkbench({ shell: { teamRuns: [RUN as never, second as never] } });
    await app.type("/teams");
    await app.press("return");
    app.push("team", snapshot);
    await app.press("down");
    expect(app.following("team")).toBe(1);
    expect(app.screen()).not.toContain("Store entries");
  });

  it("are no longer followed once the conductor thread is open", async () => {
    const app = await openWorkbench({
      shell: { teamRuns: [{ ...RUN, conductorThreadId: "t1" } as never] },
    });
    await app.type("/teams");
    await app.press("return");
    expect(app.following("team")).toBe(1);
    await app.press("return");
    expect(app.workbench.state().screen).toBe("thread");
    expect(app.following("team")).toBe(0);
  });
});

describe("a task that waits", () => {
  const NOW = new Date(2026, 11, 27, 14, 0).getTime();
  const at = (hours: number) => new Date(2026, 11, 27, hours, 30).toISOString();

  async function shown(wait: object) {
    const task = { id: "a", status: "ready", planned: { title: "Store entries" }, ...wait };
    const fake = fakeHost({
      answers: {},
      state: {
        shell: { projects: [], threads: [], teamRuns: [RUN as never], providers: [CLAUDE] },
      },
      snapshots: { team: { run: RUN, tasks: [task], messages: [] } },
    });
    fake.clock.now = NOW;
    const screen = createTeamsScreen(fake.host);
    await screen.enter();
    return screen.view(140, 40).map(stripAnsi).join("\n");
  }

  const parkedUntil = (iso: string) => ({
    parked: { profileId: "claude", until: iso, opensAt: iso, canStartAnyway: false },
  });

  it("says for which account, and when that opens", async () => {
    expect(await shown(parkedUntil(at(16)))).toContain("Waits for Claude Code, opens at 16:30");
  });

  it("says no more about a wait that is over", async () => {
    expect(await shown(parkedUntil(at(13)))).not.toContain("Waits for");
  });

  it("says which provider does not answer, and when it is tried again", async () => {
    expect(await shown({ outage: { profileId: "claude", nextTryAt: at(14) } })).toContain(
      "Claude Code does not answer, next try at 14:30",
    );
  });
});
