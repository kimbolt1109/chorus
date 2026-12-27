import { describe, expect, it } from "vitest";

import {
  CLAUDE,
  heldAnswer,
  openWorkbench,
  threadNamed,
  threadSnapshot,
} from "./workbench.fixtures.js";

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

  it("come after the message that was in the prompt when the dialog was opened", async () => {
    const { app, make } = await openHome();
    await app.type("one");
    await app.press("n", { ctrl: true });
    await enter(app);
    await app.type("two");
    await enter(app);
    await make();
    expect(app.sent("threads.create")).toHaveLength(1);
    expect(app.sent("threads.send").map(({ threadId, text }) => [threadId, text])).toEqual([
      ["t9", "one"],
      ["t9", "two"],
    ]);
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

  it("leave the owner in a thread opened while the provider was still checked", async () => {
    const checked = heldAnswer<object>();
    const app = await openWorkbench({
      shell: {
        threads: [threadNamed("t1"), threadNamed("t2")],
        providers: [{ ...CLAUDE, status: null }],
      },
      answer: (method) => {
        if (method === "providers.probe") return checked.promise;
        return method === "threads.create" ? threadNamed("t9") : undefined;
      },
    });
    await app.type("one");
    await enter(app);
    await app.workbench.actions.openThread("t2");
    await app.type("stop the deploy");
    checked.give(CLAUDE);
    await app.settle();
    expect(app.workbench.state().thread?.thread.id).toBe("t2");
    expect(app.toastText()).toBe("Started t9. Ctrl+O lists the threads.");
    await enter(app);
    expect(app.sent("threads.send").map(({ threadId, text }) => [threadId, text])).toEqual([
      ["t9", "one"],
      ["t2", "stop the deploy"],
    ]);
  });
});

describe("messages sent while the dialog makes a thread next to the open one", () => {
  async function askForThread() {
    const { app, make, refuse } = await openHome();
    await app.workbench.actions.openThread("t1");
    await app.press("n", { ctrl: true });
    await enter(app);
    return { app, make, refuse };
  }

  it("go to the new thread", async () => {
    const { app, make } = await askForThread();
    expect(app.toastText()).toBe("Starting a thread…");
    await app.type("drop the old table");
    await enter(app);
    expect(app.sent("threads.send")).toEqual([]);
    await make();
    expect(app.sent("threads.send")).toMatchObject([
      { threadId: "t9", text: "drop the old table" },
    ]);
    expect(app.workbench.state().thread?.thread.id).toBe("t9");
    await app.type("and vacuum");
    await enter(app);
    expect(app.sent("threads.send")).toMatchObject([{}, { threadId: "t9", text: "and vacuum" }]);
  });

  it.each(["t2", "t1"])("go to %s when the owner has chosen that since", async (threadId) => {
    const { app, make } = await askForThread();
    await app.workbench.actions.openThread(threadId);
    await app.type("go on");
    await enter(app);
    expect(app.sent("threads.send")).toMatchObject([{ threadId, text: "go on" }]);
    await make();
    expect(app.workbench.state().thread?.thread.id).toBe(threadId);
  });

  it("are back in the prompt when it cannot be made, and go to the open thread then", async () => {
    const { app, refuse } = await askForThread();
    await app.type("go on");
    await enter(app);
    await refuse();
    expect(app.workbench.state().draft.text).toBe("go on");
    await enter(app);
    expect(app.sent("threads.send")).toMatchObject([{ threadId: "t1", text: "go on" }]);
  });
});

describe("a fork", () => {
  /** With t1 open and /fork sent; the server makes t9 when `make` is called. */
  async function askForFork() {
    const forked = heldAnswer<object>();
    const app = await openWorkbench({
      answer: (method) => (method === "threads.fork" ? forked.promise : undefined),
      shell: { threads: [threadNamed("t1"), threadNamed("t2")] },
    });
    await app.workbench.actions.openThread("t1");
    await app.type("/fork");
    await enter(app);
    expect(app.sent("threads.fork")).toEqual([{ threadId: "t1" }]);
    const make = async () => {
      forked.give(threadNamed("t9"));
      await app.settle();
    };
    const refuse = async () => {
      forked.refuse("Nothing to fork");
      await app.settle();
    };
    return { app, make, refuse };
  }

  it("is opened when the owner waited for it", async () => {
    const { app, make } = await askForFork();
    await make();
    expect(app.workbench.state().thread?.thread.id).toBe("t9");
    expect(app.toastText()).toBe("Forked into t9.");
  });

  it("does not pull the owner out of a thread opened since", async () => {
    const { app, make } = await askForFork();
    await app.workbench.actions.openThread("t2");
    await app.type("stop the deploy");
    await make();
    expect(app.workbench.state().thread?.thread.id).toBe("t2");
    expect(app.toastText()).toBe("Forked into t9. Ctrl+O lists the threads.");
    await enter(app);
    expect(app.sent("threads.send")).toMatchObject([{ threadId: "t2", text: "stop the deploy" }]);
  });

  it("gets a message that is sent while it is being made", async () => {
    const { app, make } = await askForFork();
    expect(app.toastText()).toBe("Starting a thread…");
    await app.type("try it the other way");
    await enter(app);
    expect(app.sent("threads.send")).toEqual([]);
    await make();
    expect(app.sent("threads.send")).toMatchObject([
      { threadId: "t9", text: "try it the other way" },
    ]);
  });

  it("leaves such a message in the prompt when it cannot be made", async () => {
    const { app, refuse } = await askForFork();
    await app.type("try it the other way");
    await enter(app);
    await refuse();
    expect(app.toastText()).toBe("Nothing to fork");
    expect(app.workbench.state()).toMatchObject({
      draft: { text: "try it the other way" },
      thread: { thread: { id: "t1" } },
    });
    expect(app.sent("threads.send")).toEqual([]);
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

  it("finds the chosen thread open once it has arrived", async () => {
    const app = await openWorkbench({ thread: () => null });
    await app.workbench.actions.openThread("t1");
    expect(app.workbench.state().openingThreadId).toBe("t1");
    app.push("thread", threadSnapshot("t1"));
    expect(app.workbench.state().openingThreadId).toBeNull();
    expect(app.screen()).not.toContain("Opening t1");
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
