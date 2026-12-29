import { describe, expect, it } from "vitest";

import {
  heldAnswer,
  openWorkbench,
  questionAsked,
  threadNamed,
  threadSnapshot,
  type FakeServer,
} from "./workbench.fixtures.js";

/** An open thread whose agent asks these parts, read by the owner unless told otherwise. */
async function openThread(server: FakeServer = {}) {
  const app = await openWorkbench(server);
  await app.workbench.actions.openThread("t1");
  return {
    ...app,
    /** Shows the question, and lets the owner read it. */
    question: (
      ...parts: Parameters<typeof questionAsked> extends [string, ...infer P] ? P : never
    ) => {
      app.ask(questionAsked("q1", ...parts));
      app.clock.now += 5_000;
    },
    draft: () => app.workbench.state().draft.text,
    decisions: () => app.sent("threads.respond").map(({ decision }) => decision),
    sentTexts: () => app.sent("threads.send").map(({ text }) => text),
  };
}

/** A command that waits for a yes. */
function approvalAsked(id: string) {
  const { request, ...rest } = questionAsked(id, { id: "x" });
  return {
    ...rest,
    request: {
      kind: "approval" as const,
      id,
      subject: "command" as const,
      title: "Run it",
      detail: "",
      options: [{ id: "once", label: "Allow", kind: "allow_once" as const }],
      openedAt: request.openedAt,
    },
  };
}

const answers = (given: Record<string, string>) => ({ type: "answers", answers: given });

describe("a message that was being written when a question came", () => {
  it("is sent as a message by Enter, and leaves the question open", async () => {
    const app = await openThread();
    await app.type("Also fix the footer");
    app.question({ id: "env" });
    await app.type(" in 2 places");
    expect(app.screen()).toContain("Your message is not the answer");
    await app.press("return");
    expect(app.decisions()).toEqual([]);
    expect(app.sentTexts()).toEqual(["Also fix the footer in 2 places"]);

    await app.type("staging");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "staging" })]);
  });

  it("is still a message when the first word came as the question did", async () => {
    const app = await openThread();
    app.ask(questionAsked("q1", { id: "env" }));
    app.clock.now += 100;
    await app.type("Also");
    app.clock.now += 5_000;
    await app.type(" this");
    await app.press("return");
    expect(app.decisions()).toEqual([]);
    expect(app.sentTexts()).toEqual(["Also this"]);
  });

  it("waits while the owner answers after Tab, and is back once the question is closed", async () => {
    const app = await openThread();
    await app.type("Also fix the footer");
    await app.workbench.actions.uploadAttachment("notes.txt");
    app.question({ id: "env" });
    await app.press("tab");
    expect(app.draft()).toBe("");
    expect(app.screen()).toContain("Your message waits");
    await app.type("staging");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "staging" })]);
    app.ask();
    expect(app.draft()).toBe("Also fix the footer");
    expect(app.workbench.state().attachments).toHaveLength(1);
    await app.press("return");
    expect(app.sentTexts()).toEqual(["Also fix the footer"]);
  });

  it("is not taken for an answer when it comes back because it was refused", async () => {
    const replies: ReturnType<typeof heldAnswer<object>>[] = [];
    const app = await openThread({
      answer: (method) => {
        if (method !== "threads.send") return undefined;
        const reply = heldAnswer<object>();
        replies.push(reply);
        return reply.promise;
      },
    });
    await app.type("First");
    void app.tap("return");
    await app.settle();
    await app.type("Second");
    app.question({ id: "env" });
    await app.press("tab");
    replies[0]?.refuse("The database is locked");
    await app.settle();
    expect(app.draft()).toBe("First");
    expect(app.screen()).toContain("Your message is not the answer");

    await app.press("tab");
    await app.type("staging");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "staging" })]);
    app.ask();
    expect(app.draft()).toBe("Second\n\nFirst");
  });

  it.each([
    ["skipped here", (app: { press(name: string): Promise<void> }) => app.press("escape")],
    ["closed elsewhere", async () => {}],
  ])("comes back alone when its question is %s", async (_how, close) => {
    const app = await openThread();
    await app.type("Also fix the footer");
    app.question({ id: "env" });
    await app.press("tab");
    await app.type("stag");
    await close(app);
    app.ask();
    expect(app.draft()).toBe("Also fix the footer");
    await app.press("up");
    expect(app.draft()).toBe("stag");
  });

  it("comes back in front of what was typed once the answer was on its way", async () => {
    const reply = heldAnswer<object>();
    const app = await openThread({
      answer: (method) => (method === "threads.respond" ? reply.promise : undefined),
    });
    await app.type("Also fix the footer");
    app.question({ id: "env" });
    await app.press("tab");
    await app.type("staging");
    void app.tap("return");
    await app.settle();
    await app.type("then the header");
    await app.press("return");
    app.ask();
    expect(app.draft()).toBe("Also fix the footer\n\nthen the header");
    expect(app.decisions()).toHaveLength(1);
  });

  it("is on the screen again when the server is lost, with the answer that was begun", async () => {
    const app = await openThread();
    await app.type("Also fix the footer");
    app.question({ id: "env" });
    await app.press("tab");
    await app.type("stag");
    app.loseServer("exit code 1");
    expect(app.screen()).toContain("Your unsent message is not saved");
    expect(app.draft()).toBe("Also fix the footer\n\nstag");
  });

  it("survives a skipped question and a decided approval", async () => {
    const app = await openThread();
    await app.type("Also this");
    app.question({ id: "env" });
    await app.press("escape");
    expect(app.decisions()).toMatchObject([{ type: "decline" }]);
    expect(app.draft()).toBe("Also this");

    app.ask(approvalAsked("a1"));
    app.clock.now += 5_000;
    await app.press("tab");
    await app.type("y");
    expect(app.decisions().at(-1)).toEqual({ type: "option", optionId: "once" });
    expect(app.draft()).toBe("Also this");
  });
});

describe("choosing with the number keys", () => {
  const several = { id: "env", multiSelect: true, choices: ["prod", "test", "dev"] };

  it("sends every choice that is marked, and a second press takes one away", async () => {
    const app = await openThread();
    app.question(several);
    for (const digit of ["1", "3", "2", "1"]) await app.type(digit);
    expect(app.draft()).toBe("");
    expect(app.screen()).toMatch(/1\) ○ prod[\s\S]*2\) ● test[\s\S]*3\) ● dev/);
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "dev, test" })]);
  });

  it("adds what is typed to the choices", async () => {
    const app = await openThread();
    app.question(several);
    await app.type("1");
    await app.type("my laptop 2");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "prod, my laptop 2" })]);
  });

  it("keeps the last choice where only one can be chosen, and typed words replace it", async () => {
    const app = await openThread();
    app.question({ id: "env" }, { id: "branch" });
    await app.type("1");
    await app.type("2");
    await app.press("return");
    await app.type("1");
    await app.press("tab", { shift: true });
    await app.press("tab");
    expect(app.screen()).toContain("1) ● prod");
    await app.type("main");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "test", branch: "main" })]);
  });

  it.each([
    { typed: "10", choices: ["1", "2", "3"], multiSelect: false },
    { typed: "10 retries", choices: ["prod", "test"], multiSelect: false },
    { typed: "12 retries", choices: ["prod", "test"], multiSelect: false },
    { typed: "15 minutes", choices: ["prod", "test"], multiSelect: false },
    { typed: "2GB", choices: ["prod", "test"], multiSelect: false },
    { typed: "10 retries", choices: ["prod", "test"], multiSelect: true },
    { typed: "1 2 or 3", choices: ["prod", "test", "dev"], multiSelect: true },
    { typed: "2 more please", choices: ["prod", "test"], multiSelect: true },
    { typed: "2GB", choices: ["8GB", "4GB", "2GB"], multiSelect: true },
  ])("sends $typed as it is typed (several: $multiSelect)", async ({ typed, ...part }) => {
    const app = await openThread();
    app.question({ id: "count", ...part });
    await app.type(typed);
    expect(app.draft()).toBe(typed);
    expect(app.screen()).not.toMatch(/\d\) ●/);
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ count: typed })]);
  });

  it("gives back only the marks of the number that is typed on", async () => {
    const app = await openThread();
    app.question(several, { id: "branch" });
    await app.type("3");
    await app.press("tab");
    await app.press("tab", { shift: true });
    await app.type("20 more");
    await app.press("return");
    await app.type("1");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "dev, 20 more", branch: "prod" })]);
  });

  it("keeps the marks when only a space follows", async () => {
    const app = await openThread();
    app.question(several);
    await app.type("13 ");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "prod, dev" })]);
  });

  it("types a number that is no choice, and takes no other answer where none is allowed", async () => {
    const app = await openThread();
    app.question({ id: "count", choices: [] }, { id: "env", allowFreeText: false });
    await app.type("5");
    await app.press("return");
    await app.type("staging");
    await app.press("return");
    expect(app.toastText()).toBe("Press the number of a choice. No other answer is taken here.");
    expect(app.draft()).toBe("staging");
    expect(app.decisions()).toEqual([]);
    await app.press("u", { ctrl: true });
    await app.type("Prod");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ count: "5", env: "prod" })]);
  });
});

describe("a question that takes only its choices", () => {
  const only = (...choices: string[]) => ({ id: "env", allowFreeText: false, choices });

  it("is answered with a number key, also after a stray letter", async () => {
    const app = await openThread();
    app.question(only("prod", "test"));
    await app.type("p");
    await app.press("return");
    expect(app.toastText()).toBe("Press the number of a choice. No other answer is taken here.");
    await app.type("2");
    expect(app.draft()).toBe("");
    expect(app.screen()).toContain("2) ● test");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "test" })]);
  });

  it("takes the name of a choice that has a number in it", async () => {
    const app = await openThread();
    app.question(only("v2", "v1"));
    await app.type("v1");
    expect(app.draft()).toBe("v1");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "v1" })]);
  });

  it("leaves a message in the prompt alone", async () => {
    const app = await openThread();
    await app.type("Also this");
    app.question(only("prod", "test"));
    await app.type(" in 2 places");
    await app.press("return");
    expect(app.sentTexts()).toEqual(["Also this in 2 places"]);
  });
});

describe("a question with several parts", () => {
  it("keeps what is typed for a part when the owner looks at another", async () => {
    const app = await openThread();
    app.question({ id: "env" }, { id: "branch" });
    await app.type("staging");
    await app.press("tab");
    expect(app.draft()).toBe("");
    expect(app.screen()).toContain("Which branch?");
    await app.type("main");
    await app.press("tab", { shift: true });
    expect(app.draft()).toBe("staging");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "staging", branch: "main" })]);
  });

  const LOG = ["a1", "a2", "a3", "a4", "a5"].join("\n");
  const MORE = LOG.replaceAll("a", "b");

  it("sends the text of a long paste in one part when a message was sent from another", async () => {
    const app = await openThread();
    app.question({ id: "log", choices: [] }, { id: "env" });
    await app.workbench.handlePaste(LOG);
    await app.press("tab");
    await app.type("wait a moment");
    await app.press("return", { ctrl: true });
    expect(app.sentTexts()).toEqual(["wait a moment"]);
    await app.type("staging");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ log: LOG, env: "staging" })]);
  });

  it("sends the long pastes of two parts apart when a refused message came between", async () => {
    const reply = heldAnswer<object>();
    const app = await openThread({
      answer: (method) => (method === "threads.send" ? reply.promise : undefined),
    });
    await app.workbench.handlePaste("m\n".repeat(5));
    void app.tap("return");
    await app.settle();
    app.question({ id: "log", choices: [] }, { id: "env" });
    await app.workbench.handlePaste(LOG);
    await app.press("tab");
    reply.refuse("Not connected");
    await app.settle();
    await app.press("tab");
    await app.workbench.handlePaste(MORE);
    await app.press("tab", { shift: true });
    expect(app.draft().trim()).toBe("[Pasted text #1 +5 lines]");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ log: LOG, env: MORE })]);
  });

  it("goes to the part that has no answer yet before it is sent", async () => {
    const app = await openThread();
    app.question({ id: "env" }, { id: "branch" });
    await app.press("tab");
    await app.type("main");
    await app.press("return");
    expect(app.decisions()).toEqual([]);
    expect(app.screen()).toContain("Which env?");
    await app.type("2");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "test", branch: "main" })]);
  });
});

describe("a question the owner leaves for another thread and comes back to", () => {
  /** t1 asks these parts, and so does t2 when told to; `visit` opens a thread and reads it. */
  async function openTwo(parts: Parameters<typeof questionAsked>[1][], other = false) {
    const asked = { t1: [questionAsked("q1", ...parts)], t2: [questionAsked("q2", ...parts)] };
    const app = await openThread({
      shell: { threads: [threadNamed("t1"), threadNamed("t2")] },
      thread: (id) =>
        threadSnapshot(id, { requests: id === "t1" ? asked.t1 : other ? asked.t2 : [] }),
    });
    const visit = async (id: string) => {
      await app.workbench.actions.openThread(id);
      app.clock.now += 5_000;
    };
    app.clock.now += 5_000;
    return { app, visit };
  }

  it("still has the answer that was begun, typed on at once", async () => {
    const { app, visit } = await openTwo([{ id: "env" }]);
    await app.type("stag");
    await visit("t2");
    await app.workbench.actions.openThread("t1");
    await app.type("ing");
    app.clock.now += 5_000;
    expect(app.screen()).toContain("answer: staging");
    await app.press("return");
    expect(app.sentTexts()).toEqual([]);
    expect(app.decisions()).toEqual([answers({ env: "staging" })]);
  });

  it("still has its marks, and the words of each part, also after another question", async () => {
    const { app, visit } = await openTwo([{ id: "env" }, { id: "branch" }], true);
    await app.type("2");
    await app.press("tab");
    await app.type("main");
    await visit("t2");
    expect(app.screen()).toContain("Which env?");
    expect(app.screen()).toContain("Your message is not the answer");
    await visit("t1");
    expect(app.screen()).toContain("Which branch?");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "test", branch: "main" })]);
  });

  it("reads a number pressed on the earlier visit as a mark, not as the start of a text", async () => {
    const { app, visit } = await openTwo([{ id: "env" }]);
    await app.type("1");
    await visit("t2");
    await visit("t1");
    expect(app.screen()).toContain("1) ● prod");
    await app.type("main");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "main" })]);
  });

  it.each([
    ["written before the question came", "Also this", ""],
    ["begun as the owner came back", "", "Also this"],
  ])("still tells a message that was %s from an answer", async (_when, before, after) => {
    const { app, visit } = await openTwo([{ id: "env" }]);
    await visit("t2");
    await app.type(before);
    for (const id of ["t1", "t2"]) await visit(id);
    await app.workbench.actions.openThread("t1");
    await app.type(after);
    app.clock.now += 5_000;
    await app.press("return");
    expect(app.decisions()).toEqual([]);
    expect(app.sentTexts()).toEqual(["Also this"]);
  });

  it("does not take a message for its answer", async () => {
    const { app, visit } = await openTwo([{ id: "env" }]);
    await app.type("stag");
    await visit("t2");
    await app.press("u", { ctrl: true });
    await app.type("Stop the deploy");
    await visit("t1");
    expect(app.screen()).toContain("Your message is not the answer");
    await app.press("return");
    expect(app.decisions()).toEqual([]);
    expect(app.sentTexts()).toEqual(["Stop the deploy"]);
  });
});

describe("a skipped question", () => {
  it("takes the answer that was begun out of the prompt, unless the server refuses", async () => {
    let isRefusing = true;
    const app = await openThread({
      answer: (method) => {
        if (method === "threads.respond" && isRefusing) throw new Error("Not connected");
      },
    });
    app.question({ id: "env" });
    await app.type("stag");
    await app.press("escape");
    expect(app.toastText()).toBe("Not connected");
    expect(app.draft()).toBe("stag");
    isRefusing = false;
    await app.press("escape");
    expect(app.draft()).toBe("");
    expect(app.decisions()).toMatchObject([{ type: "decline" }, { type: "decline" }]);
  });
});

describe("files attached to the next message", () => {
  it("stay in the prompt when a question is answered", async () => {
    const app = await openThread();
    app.question({ id: "env" });
    await app.workbench.actions.uploadAttachment("notes.txt");
    await app.type("staging");
    await app.press("return");
    expect(app.decisions()).toEqual([answers({ env: "staging" })]);
    app.ask();
    await app.type("Read this");
    await app.press("return");
    expect(app.sent("threads.send")).toMatchObject([
      { text: "Read this", attachments: [{ name: "notes.txt" }] },
    ]);
  });
});

describe("an answer the server refuses", () => {
  it.each([
    ["an answer", questionAsked("q1", { id: "env" }), "2", answers({ env: "test" })],
    ["an approval", approvalAsked("q1"), "y", { type: "option", optionId: "once" }],
  ])("can be given again: %s", async (_name, request, key, decision) => {
    let refusals = 1;
    const app = await openThread({
      answer: (method) => {
        if (method === "threads.respond" && refusals-- > 0) throw new Error("Not connected");
      },
    });
    app.ask(request);
    app.clock.now += 5_000;
    const give = async () => {
      await app.type(key);
      if (request.request.kind === "question") await app.press("return");
    };
    await give();
    expect(app.toastText()).toBe("Not connected");
    await give();
    await give();
    expect(app.decisions()).toEqual([decision, decision]);
  });

  it("is there again, with what was typed since, and is not sent twice at once", async () => {
    const reply = heldAnswer<object>();
    const app = await openThread({
      answer: (method) => (method === "threads.respond" ? reply.promise : undefined),
    });
    app.question({ id: "env", multiSelect: true });
    await app.type("1");
    await app.type("staging");
    const sending = app.tap("return");
    await app.settle();
    expect(app.draft()).toBe("");
    await app.press("return");
    await app.type("too");
    reply.refuse("Not connected");
    await sending;
    expect(app.decisions()).toHaveLength(1);
    expect(app.toastText()).toBe("Not connected");
    expect(app.draft()).toBe("staging\n\ntoo");
    expect(app.screen()).toContain("1) ● prod");
  });

  it("does not become the answer to the next question", async () => {
    const reply = heldAnswer<object>();
    const app = await openThread({
      answer: (method) => (method === "threads.respond" ? reply.promise : undefined),
    });
    app.question({ id: "env" });
    await app.type("staging");
    void app.tap("return");
    await app.settle();
    app.ask(questionAsked("q2", { id: "branch" }));
    app.clock.now += 5_000;
    reply.refuse("Already answered");
    await app.settle();
    expect(app.toastText()).toBe("Already answered");
    expect(app.draft()).toBe("");
    await app.press("up");
    expect(app.draft()).toBe("staging");
  });

  it("does not close the next question with the answer to the one before", async () => {
    const app = await openThread();
    app.question({ id: "env" }, { id: "branch" });
    await app.type("2");
    await app.press("return");
    app.ask(questionAsked("q2", { id: "env" }));
    app.clock.now += 5_000;
    expect(app.screen()).toContain("Which env?");
    await app.press("return");
    expect(app.decisions()).toEqual([]);
    expect(app.toastText()).toBe("Press a number or type an answer first.");
  });
});
