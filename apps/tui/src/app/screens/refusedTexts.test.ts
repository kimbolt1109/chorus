import { describe, expect, it } from "vitest";

import { CLAUDE, heldAnswer, openWorkbench, type FakeServer } from "@/app/workbench.fixtures.js";

const AT = "2026-12-01T10:00:00.000Z";

const run = (id: string, goal: string) =>
  ({
    id,
    goal,
    status: "awaiting_plan_approval",
    projectId: "p1",
    options: { conductor: { model: "opus-5" }, maxParallel: 2, reviewersPerTask: 1 },
    plan: null,
    feedback: [],
    conductorThreadId: null,
    integrationBranch: null,
    baseBranch: null,
    baseRef: null,
    summary: null,
    failure: null,
    createdAt: AT,
    updatedAt: AT,
  }) as never;

const councils = ["c1", "c2"].map((id) => ({
  id,
  question: `Question ${id}`,
  format: "council",
  status: "decided",
  seats: [],
  createdAt: AT,
}));

const humanQuestion = (id: string, requireReason = false) => ({
  id,
  title: `Asks ${id}`,
  prompt: "Ship it?",
  kind: "decision",
  choices: [],
  requireReason,
  status: "open",
  workflowName: "Release",
});

const automation = {
  workflows: [],
  runs: [],
  questions: [humanQuestion("q1"), humanQuestion("q2", true)],
  schedules: [],
  deliveries: [],
};

/** A section of a server that holds what `method` sends until the test answers. */
async function open(section: string, method: string, server: Record<string, unknown> = {}) {
  const replies: ReturnType<typeof heldAnswer<object>>[] = [];
  const shell: FakeServer["shell"] = {
    teamRuns: [run("r1", "First run"), run("r2", "Second run")],
    providers: [CLAUDE],
  };
  const app = await openWorkbench({
    shell,
    answer: (asked) => {
      if (asked !== method) return server[asked];
      const reply = heldAnswer<object>();
      replies.push(reply);
      return reply.promise;
    },
  });
  await app.type(section);
  await app.press("return");
  app.push("automation", automation);
  app.screen();
  const refuse = async (index = replies.length - 1) => {
    replies[index]?.refuse("The database is locked");
    await app.settle();
  };
  const take = async (index = replies.length - 1) => {
    replies[index]?.give({ council: councils[0] });
    await app.settle();
  };
  /** Enter, without waiting for the server. */
  const enter = async () => {
    void app.tap("return");
    await app.settle();
  };
  return { app, refuse, take, enter };
}

interface Case {
  readonly what: string;
  readonly section: string;
  readonly key: string;
  readonly method: string;
  readonly sent: object;
  readonly server?: Record<string, unknown>;
}

const cases: readonly Case[] = [
  {
    what: "a post to the team board",
    section: "/teams",
    key: "p",
    method: "teams.post",
    sent: { runId: "r1", to: "all", text: "Use tabs" },
  },
  {
    what: "the reason a plan is rejected",
    section: "/teams",
    key: "x",
    method: "teams.rejectPlan",
    sent: { runId: "r1", feedback: "Use tabs" },
  },
  {
    what: "the feedback a run is sent back with",
    section: "/teams",
    key: "b",
    method: "teams.feedback",
    sent: { runId: "r1", text: "Use tabs" },
  },
  {
    what: "a follow-up to a council",
    section: "/councils",
    key: "f",
    method: "councils.followUp",
    sent: { councilId: "c1", question: "Use tabs" },
    server: { "councils.list": { councils, nextCursor: null }, "councils.get": {} },
  },
  {
    what: "the answer to a workflow",
    section: "/workflows",
    key: "return",
    method: "humanQueue.answer",
    sent: { questionId: "q1", answer: "Use tabs" },
  },
];

describe.each(cases)("$what", ({ section, key, method, sent, server }) => {
  const write = async (app: Awaited<ReturnType<typeof openWorkbench>>) => {
    if (key === "return") await app.press("return");
    else await app.type(key);
    await app.type("Use tabs");
  };

  it("goes to the row it was written for", async () => {
    const { app, take, enter } = await open(section, method, server);
    await write(app);
    await enter();
    await take();
    expect(app.sent(method)).toEqual([sent]);
    expect(app.workbench.state().modal).toBeNull();
  });

  it("is asked for again with its words and the reason when it was refused", async () => {
    const { app, refuse, enter } = await open(section, method, server);
    await write(app);
    await enter();
    await app.press("down");
    await refuse();
    const { modal } = app.workbench.state();
    expect(modal).toMatchObject({ kind: "prompt", value: { text: "Use tabs" } });
    expect(modal?.kind === "prompt" && modal.label).toContain("The database is locked");
    await enter();
    expect(app.sent(method)).toEqual([sent, sent]);
  });

  it("is offered on that row later when the owner is elsewhere by then", async () => {
    const { app, refuse, enter } = await open(section, method, server);
    await write(app);
    await enter();
    await app.press("escape");
    await refuse();
    expect(app.workbench.state().modal).toBeNull();
    expect(app.toastText()).toMatch(/again: The database is locked$/);

    await app.type(section);
    await app.press("return");
    app.screen();
    if (key === "return") await app.press("return");
    else await app.type(key);
    expect(app.workbench.state().modal).toMatchObject({ value: { text: "Use tabs" } });
  });

  it("is let go when the owner sends it empty", async () => {
    const { app, refuse, enter } = await open(section, method, server);
    await write(app);
    await enter();
    await refuse();
    await app.press("u", { ctrl: true });
    await enter();
    expect(app.sent(method)).toHaveLength(1);
    if (key === "return") await app.press("return");
    else await app.type(key);
    expect(app.workbench.state().modal).toMatchObject({ value: { text: "" } });
  });
});

describe("a form that was refused", () => {
  it.each([
    {
      what: "a new council",
      section: "/councils",
      method: "councils.start",
      server: { "councils.list": { councils, nextCursor: null }, "councils.get": {} },
      fields: 2,
    },
    {
      what: "a new timer",
      section: "/timers",
      method: "timers.create",
      server: {
        "timers.list": { timers: [] },
        "timers.targets": { targets: [{ handle: "thread:t1", title: "Refactor" }] },
      },
      fields: 3,
    },
    {
      what: "a new schedule",
      section: "/schedules",
      method: "schedules.save",
      server: {},
      fields: 3,
    },
    {
      what: "a new lesson",
      section: "/playbook",
      method: "playbook.save",
      server: {
        "playbook.get": {
          mode: "off",
          lessons: [],
          reflections: [],
          latestRunId: null,
          minPerSide: 6,
          maxPerSide: 30,
        },
      },
      fields: 4,
    },
  ])("is open again with everything in it: $what", async ({ section, method, server, fields }) => {
    const { app, refuse, enter } = await open(section, method, server);
    await app.type("n");
    await app.type("Use tabs");
    for (let field = 0; field < fields; field += 1) await enter();
    expect(app.sent(method)).toHaveLength(1);
    await refuse();
    expect(app.toastText()).toMatch(/^Not .*: The database is locked$/);
    const { modal } = app.workbench.state();
    expect(modal?.kind === "form" && Object.values(modal.values)).toContain("Use tabs");
    for (let field = 0; field < fields; field += 1) await enter();
    expect(app.sent(method)[1]).toEqual(app.sent(method)[0]);
  });
});

describe("a dialog of a run that is gone from the list", () => {
  it("still acts on the run it was opened for", async () => {
    const { app, enter } = await open("/teams", "teams.rejectPlan");
    await app.type("x");
    app.event("shell", { type: "team.removed", runId: "r1" });
    app.screen();
    await app.type("Split it");
    await enter();
    expect(app.sent("teams.rejectPlan")).toEqual([{ runId: "r1", feedback: "Split it" }]);
  });
});

describe("a workflow question that wants a reason", () => {
  it("asks for both and sends both", async () => {
    const { app, enter, take } = await open("/workflows", "humanQueue.answer");
    await app.press("down");
    await app.press("return");
    await app.type("yes");
    await enter();
    await app.type("tests pass");
    await enter();
    await take();
    expect(app.sent("humanQueue.answer")).toEqual([
      { questionId: "q2", answer: "yes", reason: "tests pass" },
    ]);
  });
});

describe("a list after something was added to it", () => {
  it("shows the new council", async () => {
    let known = [councils[0]];
    const { app, enter, take } = await open("/councils", "councils.start", {
      get "councils.list"() {
        return { councils: known, nextCursor: null };
      },
      "councils.get": {},
    });
    await app.type("n");
    await app.type("Which cache?");
    await enter();
    await enter();
    known = [{ ...councils[1]!, question: "Which cache?" }, councils[0]];
    await take();
    expect(app.screen()).toContain("Which cache?");
  });
});
