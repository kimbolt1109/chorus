import { describe, expect, it } from "vitest";

import { heldAnswer, openWorkbench, threadNamed, threadSnapshot } from "./workbench.fixtures.js";

/** Sends what is typed without waiting for the server. */
async function enter(app: Awaited<ReturnType<typeof openWorkbench>>): Promise<void> {
  void app.tap("return");
  await app.settle();
}

/** On the home screen of a server that takes its time to make a thread. */
async function openHome() {
  const created = heldAnswer<object>();
  const app = await openWorkbench({
    answer: (method) => (method === "threads.create" ? created.promise : undefined),
    shell: { threads: [threadNamed("t1"), threadNamed("t2")] },
  });
  const make = async () => {
    created.give(threadNamed("t9"));
    await app.settle();
  };
  const refuse = async () => {
    created.refuse("no free session");
    await app.settle();
  };
  return { app, make, refuse };
}

describe("messages sent while their thread is being made", () => {
  it("all go to that one thread, in the order they were sent", async () => {
    const { app, make } = await openHome();
    await app.type("one");
    await enter(app);
    expect(app.toastText()).toBe("Starting a thread…");
    await enter(app);
    await app.type("two");
    await enter(app);
    await app.type("three");
    await make();
    expect(app.sent("threads.create")).toHaveLength(1);
    expect(app.sent("threads.send").map(({ threadId, text }) => [threadId, text])).toEqual([
      ["t9", "one"],
      ["t9", "two"],
    ]);
    expect(app.workbench.state().draft.text).toBe("three");
  });

  it("go to a thread that the dialog is making", async () => {
    const { app, make } = await openHome();
    await app.press("n", { ctrl: true });
    void app.tap("return");
    await app.settle();
    await app.type("two");
    await enter(app);
    await make();
    expect(app.sent("threads.create")).toHaveLength(1);
    expect(app.sent("threads.send")).toMatchObject([{ threadId: "t9", text: "two" }]);
  });

  it("are all back in the prompt when the thread cannot be made", async () => {
    const { app, refuse } = await openHome();
    for (const text of ["one", "two"]) {
      await app.type(text);
      await enter(app);
    }
    await refuse();
    expect(app.toastText()).toBe("no free session");
    expect(app.workbench.state().draft.text).toBe("one\n\ntwo");
    expect(app.sent("threads.send")).toEqual([]);
  });

  it("reach it without pulling the owner out of a thread opened since", async () => {
    const { app, make } = await openHome();
    await app.type("one");
    await enter(app);
    await app.workbench.actions.openThread("t2");
    await make();
    expect(app.sent("threads.send")).toMatchObject([{ threadId: "t9", text: "one" }]);
    expect(app.workbench.state().thread?.thread.id).toBe("t2");
  });
});

describe("a message sent while the chosen thread is loading", () => {
  it("goes to the chosen thread", async () => {
    const app = await openWorkbench({ thread: () => null });
    await app.workbench.actions.openThread("t1");
    expect(app.screen()).toContain("Opening t1");
    await app.type("go on");
    await enter(app);
    expect(app.sent("threads.create")).toEqual([]);
    expect(app.sent("threads.send")).toMatchObject([{ threadId: "t1", text: "go on" }]);
  });

  it("starts a new thread when the chosen one cannot be loaded", async () => {
    const app = await openWorkbench({ thread: () => null, answer: () => threadNamed("t9") });
    await app.workbench.actions.openThread("t1");
    app.end("thread", "error");
    await app.type("go on");
    await enter(app);
    expect(app.sent("threads.send")).toMatchObject([{ threadId: "t9", text: "go on" }]);
  });
});

describe("a message after the open thread is gone", () => {
  /** With t1 open; the server makes t9 when it is asked for a thread. */
  const open = async () => {
    const app = await openWorkbench({
      answer: (method) => (method === "threads.create" ? threadNamed("t9") : undefined),
    });
    await app.workbench.actions.openThread("t1");
    return app;
  };

  it.each([
    [
      "the owner deleted it",
      async (app: Awaited<ReturnType<typeof open>>) => {
        await app.workbench.actions.deleteThread();
      },
    ],
    [
      "it was deleted elsewhere",
      async (app: Awaited<ReturnType<typeof open>>) => {
        app.event("thread", { type: "thread.removed", threadId: "t1" });
      },
    ],
    [
      "its stream ended for that",
      async (app: Awaited<ReturnType<typeof open>>) => app.end("thread", "removed"),
    ],
  ])("starts a new one when %s", async (_reason, leave) => {
    const app = await open();
    await leave(app);
    // A late snapshot of the deleted thread must not bring it back.
    app.push("thread", threadSnapshot("t1"));
    expect(app.workbench.state().thread).toBeNull();
    await app.type("next");
    await enter(app);
    expect(app.sent("threads.send")).toMatchObject([{ threadId: "t9", text: "next" }]);
  });
});
