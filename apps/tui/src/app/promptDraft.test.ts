import { describe, expect, it } from "vitest";

import { heldAnswer, openWorkbench } from "./workbench.fixtures.js";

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
    expect(app.sent("threads.create")).toMatchObject([
      { message: { text: `fix this ${TWELVE_LINES}`, attachments: [{ name: "notes.txt" }] } },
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
    expect(app.sent("threads.create")).toMatchObject([
      { message: { text: "", attachments: [{ name: "notes.txt" }] } },
    ]);
  });

  it("is back in the prompt, whole, when the server refuses the thread", async () => {
    const app = await openWorkbench({
      answer: (method) => {
        if (method === "threads.create") throw new Error("no free session");
      },
    });
    await app.workbench.actions.uploadAttachment("notes.txt");
    await app.type("fix this ");
    await app.workbench.handlePaste(TWELVE_LINES);
    await make(app);
    expect(app.toastText()).toBe("no free session");
    expect(app.workbench.state().draft.text.trim()).toBe(`fix this ${CHIP}`);
    expect(app.workbench.state().attachments.map(({ name }) => name)).toEqual(["notes.txt"]);

    await make(app);
    expect(app.sent("threads.create")[1]).toEqual(app.sent("threads.create")[0]);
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
    expect(app.sent("threads.create")).toMatchObject([{ message: { text: "one" } }]);
    expect(app.workbench.state().draft.text).toBe("two");
  });
});

describe("a message the server refuses", () => {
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
    return { app, enter, refuse };
  }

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
