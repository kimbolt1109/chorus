import type { Attachment } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createTextInput } from "@/ui/textInput.js";
import { createPromptDraft } from "./promptDraft.js";
import { createAppState } from "./state.js";
import {
  heldAnswer,
  openWorkbench,
  questionAsked,
  threadNamed,
  type WorkbenchRig,
} from "./workbench.fixtures.js";

const TWELVE_LINES = Array.from({ length: 12 }, (_, index) => `row ${index + 1}`).join("\n");
const CHIP = "[Pasted text #1 +12 lines]";

describe("a message for a new thread from the dialog", () => {
  /** Ctrl+N and Enter, with what is in the prompt. */
  async function make(app: Awaited<ReturnType<typeof openWorkbench>>) {
    await app.press("n", { ctrl: true });
    const making = app.tap("return");
    await app.settle();
    return making;
  }

  it("carries the text of a long paste and the attached files", async () => {
    const app = await openWorkbench({ answer: () => ({ id: "t2", title: "New" }) });
    await app.workbench.actions.uploadAttachment("notes.txt");
    await app.type("fix this ");
    await app.workbench.handlePaste(TWELVE_LINES);
    await make(app);
    expect(app.sent("threads.send")).toMatchObject([
      {
        threadId: "t2",
        text: `fix this ${TWELVE_LINES}`,
        attachments: [{ name: "notes.txt" }],
        delivery: "queue",
      },
    ]);
    expect(app.workbench.state()).toMatchObject({
      draft: { text: "" },
      pastes: [],
      attachments: [],
    });
  });

  it("is sent when it is only a file", async () => {
    const app = await openWorkbench({ answer: () => ({ id: "t2", title: "New" }) });
    await app.workbench.actions.uploadAttachment("notes.txt");
    await make(app);
    expect(app.sent("threads.send")).toMatchObject([
      { threadId: "t2", text: "", attachments: [{ name: "notes.txt" }] },
    ]);
  });

  it("is back in the prompt, whole, when the server refuses the thread", async () => {
    let isFull = true;
    const app = await openWorkbench({
      answer: (method) => {
        if (method === "threads.create" && isFull) throw new Error("no free session");
        return { id: "t2", title: "New" };
      },
    });
    await app.workbench.actions.uploadAttachment("notes.txt");
    await app.type("fix this ");
    await app.workbench.handlePaste(TWELVE_LINES);
    await make(app);
    expect(app.toastText()).toBe("no free session");
    expect(app.workbench.state().draft.text.trim()).toBe(`fix this ${CHIP}`);
    expect(app.workbench.state().attachments.map(({ name }) => name)).toEqual(["notes.txt"]);
    expect(app.sent("threads.send")).toEqual([]);

    isFull = false;
    await make(app);
    expect(app.sent("threads.send")).toMatchObject([
      { text: `fix this ${TWELVE_LINES}`, attachments: [{ name: "notes.txt" }] },
    ]);
  });

  it("is sent under an id of its own, which it keeps when the answer is lost", async () => {
    let isLost = true;
    const app = await openWorkbench({
      answer: (method) => {
        if (method === "threads.send" && isLost) throw new Error("The connection was lost");
        return threadNamed("t2");
      },
    });
    await app.type("one");
    await make(app);
    expect(app.toastText()).toBe("The connection was lost");
    expect(app.workbench.state().draft.text).toBe("one");

    isLost = false;
    await app.press("return");
    const [first, second] = app.sent("threads.send");
    expect(first).toMatchObject({ threadId: "t2", text: "one" });
    expect(first?.clientMessageId).toBeTypeOf("string");
    expect(second).toEqual(first);
    expect(app.sent("threads.create")).toHaveLength(1);
  });

  it("is not with the server yet when the answer about the thread is lost", async () => {
    const app = await openWorkbench({
      answer: (method) => {
        if (method === "threads.create") throw new Error("The connection was lost");
      },
    });
    await app.type("deploy now");
    await make(app);
    expect(app.workbench.state().draft.text).toBe("deploy now");
    expect(JSON.stringify(app.sent("threads.create"))).not.toContain("deploy");
  });

  it("leaves what is typed while the thread is made in the prompt", async () => {
    const created = heldAnswer<object>();
    const app = await openWorkbench({
      answer: (method) => (method === "threads.create" ? created.promise : undefined),
    });
    await app.type("one");
    await app.press("n", { ctrl: true });
    const making = app.tap("return");
    await app.settle();
    await app.type("two");
    created.give({ id: "t2", title: "New" });
    await making;
    expect(app.sent("threads.send")).toMatchObject([{ threadId: "t2", text: "one" }]);
    expect(app.workbench.state().draft.text).toBe("two");
  });
});

/** An open thread on a server that holds every message until the test answers. */
async function openThread() {
  const answers: ReturnType<typeof heldAnswer<object>>[] = [];
  const app = await openWorkbench({
    answer: (method) => {
      if (method !== "threads.send") return undefined;
      const held = heldAnswer<object>();
      answers.push(held);
      return held.promise;
    },
  });
  await app.workbench.actions.openThread("t1");
  const enter = async () => {
    void app.tap("return");
    await app.settle();
  };
  const refuse = async (index: number) => {
    answers[index]?.refuse("The database is locked");
    await app.settle();
  };
  const sentIds = () => app.sent("threads.send").map(({ clientMessageId }) => clientMessageId);
  return { app, enter, refuse, sentIds };
}

describe("a message the server refuses", () => {
  it("comes back in front of what was typed since, with the caret where it was", async () => {
    const { app, enter, refuse } = await openThread();
    await app.type("one");
    await enter();
    await app.type("two two");
    await app.press("left");
    await refuse(0);
    expect(app.toastText()).toBe("The database is locked");
    expect(app.workbench.state().draft.text).toBe("one\n\ntwo two");
    await app.type("!");
    expect(app.workbench.state().draft.text).toBe("one\n\ntwo tw!o");
  });

  it("keeps the pastes and images of both apart, though both count from one", async () => {
    const { app, enter, refuse } = await openThread();
    const write = async (word: string) => {
      await app.type(`${word} `);
      await app.workbench.handlePaste(TWELVE_LINES.replaceAll("row", word));
      await app.workbench.actions.uploadAttachment(`${word}.png`);
    };
    await write("old");
    await enter();
    await write("new");
    await refuse(0);
    const { draft, attachments } = app.workbench.state();
    expect(draft.text.replace(/\s+/g, " ")).toBe(
      `old ${CHIP} [Image #1] new ${CHIP.replace("#1", "#2")} [Image #2]`,
    );
    expect(attachments.map(({ name }) => name)).toEqual(["old.png", "new.png"]);

    await enter();
    const [, again] = app.sent("threads.send");
    const rows = (word: string) => TWELVE_LINES.replaceAll("row", word);
    expect(again?.text).toContain(`old ${rows("old")} [Image #1]`);
    expect(again?.text).toContain(`new ${rows("new")} [Image #2]`);
  });

  it.each([{ refused: [0, 1, 2] }, { refused: [2, 1, 0] }, { refused: [1, 2, 0] }])(
    "stands in the order of sending when refused as $refused",
    async ({ refused }) => {
      const { app, enter, refuse } = await openThread();
      for (const text of ["one", "two", "three"]) {
        await app.type(text);
        await enter();
      }
      await app.type("four");
      for (const index of refused) await refuse(index);
      expect(app.workbench.state().draft.text).toBe("one\n\ntwo\n\nthree\n\nfour");
    },
  );

  it("comes back in front of a sentence that was put aside to look through the history", async () => {
    const { app, enter, refuse } = await openThread();
    await app.type("one");
    await enter();
    await app.type("two");
    await app.press("up");
    expect(app.workbench.state().draft.text).toBe("one");
    await refuse(0);
    expect(app.workbench.state().draft.text).toBe("one\n\ntwo");
  });
});

describe("the id a message is sent under", () => {
  /** Sends the text, and has the server refuse it. */
  async function refused(...texts: string[]) {
    const opened = await openThread();
    for (const text of texts) {
      await opened.app.type(text);
      await opened.enter();
    }
    for (const index of texts.keys()) await opened.refuse(index);
    return opened;
  }

  it("is its own, also when the words are the same", async () => {
    const { app, enter, sentIds } = await openThread();
    for (let turn = 0; turn < 2; turn += 1) {
      await app.type("continue");
      await enter();
    }
    const [first, second] = sentIds();
    expect(first).toMatch(/^\S{8,100}$/);
    expect(second).toMatch(/^\S{8,100}$/);
    expect(second).not.toBe(first);
  });

  it("stays when the message is sent again as it was", async () => {
    const { app, enter, refuse, sentIds } = await refused("one");
    await enter();
    await refuse(1);
    await app.type("!");
    await app.press("backspace");
    await enter();
    const [first, second, third] = sentIds();
    expect(first).toBeTypeOf("string");
    expect([second, third]).toEqual([first, first]);
  });

  it("stays with its pastes and files", async () => {
    const { app, enter, refuse, sentIds } = await openThread();
    await app.type("look at ");
    await app.workbench.handlePaste(TWELVE_LINES);
    await app.workbench.actions.uploadAttachment("shot.png");
    await enter();
    await refuse(0);
    await enter();
    const [first, second] = app.sent("threads.send");
    expect(second).toEqual(first);
    expect(sentIds()[0]).toBeTypeOf("string");
  });

  it.each([
    ["words were added", (app: WorkbenchRig) => app.type(" more")],
    [
      "a file was added",
      async (app: WorkbenchRig) => {
        await app.workbench.actions.uploadAttachment("notes.txt");
      },
    ],
    [
      "the prompt was emptied and the same words typed again",
      async (app: WorkbenchRig) => {
        await app.press("u", { ctrl: true });
        await app.type("one");
      },
    ],
  ])("is a new one when %s", async (_change, change) => {
    const { app, enter, sentIds } = await refused("one");
    await change(app);
    await enter();
    const [first, second] = sentIds();
    expect(second).toBeTypeOf("string");
    expect(second).not.toBe(first);
  });

  it("is a new one for a message that joined another one, or words typed since", async () => {
    const two = await refused("one", "two");
    await two.enter();
    expect(two.app.sent("threads.send")[2]?.text).toBe("one\n\ntwo");
    expect(new Set(two.sentIds()).size).toBe(3);

    const { app, enter, refuse, sentIds } = await openThread();
    await app.type("one");
    await enter();
    await app.type("since");
    await refuse(0);
    await enter();
    expect(new Set(sentIds()).size).toBe(2);
  });

  it("is that of the one message left of several that were put back", async () => {
    const { app, enter, refuse, sentIds } = await refused("one", "two");
    await enter();
    await refuse(2);
    while (app.workbench.state().draft.text !== "one") await app.press("backspace");
    await enter();
    const ids = sentIds();
    expect(new Set(ids).size).toBe(3);
    expect(ids[3]).toBe(ids[0]);
  });

  it("stays for a message that is only a file", async () => {
    const { app, enter, refuse, sentIds } = await openThread();
    await app.workbench.actions.uploadAttachment("notes.txt");
    await enter();
    await refuse(0);
    await enter();
    const [first, second] = sentIds();
    expect(first).toBeTypeOf("string");
    expect(second).toBe(first);
  });

  it("is a new one with another file in place of the one it had", () => {
    const file = (id: string): Attachment => ({
      id,
      kind: "file",
      name: "notes.txt",
      mime: "text/plain",
      path: "notes.txt",
      bytes: 1,
    });
    let state = createAppState({ serverUrl: "" });
    const prompt = createPromptDraft(
      () => state,
      (update) => (state = update(state)),
    );
    state = { ...state, draft: createTextInput("look"), attachments: [file("a")] };
    const first = prompt.take();
    first?.putBack();
    state = { ...state, attachments: [file("b")] };
    expect(prompt.take()?.id).not.toBe(first?.id);
  });

  it("is not used again once a message with it was taken", async () => {
    const { app, enter, sentIds } = await refused("one");
    await enter();
    await app.type("one");
    await enter();
    const [first, second, third] = sentIds();
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("stays for a message that was put aside to answer a question", async () => {
    const { app, enter, sentIds } = await refused("one");
    app.ask(questionAsked("q1", { id: "env" }));
    app.clock.now += 1_000;
    await app.press("tab");
    expect(app.workbench.state().draft.text).toBe("");
    app.ask();
    expect(app.workbench.state().draft.text).toBe("one");
    await enter();
    const [first, second] = sentIds();
    expect(first).toBeTypeOf("string");
    expect(second).toBe(first);
  });
});
