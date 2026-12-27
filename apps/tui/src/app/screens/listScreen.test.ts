import { describe, expect, it } from "vitest";

import { stripAnsi } from "@/ui/ansi.js";
import { createListScreen } from "./listScreen.js";
import { fakeHost, press } from "./testHost.js";

/** A list of names that can change at any time, with `x` to do something to the selected one. */
async function openList(names: string[]) {
  let rows = names;
  let hold: Promise<void> | null = null;
  let loads = 0;
  const done: string[] = [];
  const selected: (string | null)[] = [];
  const screen = createListScreen(fakeHost({ answers: {} }).host, {
    id: "usage",
    title: "Names",
    help: "x do it",
    async load() {
      loads += 1;
      const loaded = rows;
      await hold;
      return {
        get names() {
          return hold === null ? rows : loaded;
        },
      };
    },
    sections: (_host, data) => [
      { title: "All", rows: data.names.map((name) => ({ id: name, label: name, meta: "" })) },
    ],
    detail: (_host, _data, rowId) => [`About ${rowId ?? "nobody"}`],
    onSelect: (_host, _data, rowId) => {
      selected.push(rowId);
    },
    actions: [
      {
        key: "x",
        label: "Do it",
        async run(_host, _data, rowId) {
          done.push(rowId ?? "nobody");
        },
      },
      {
        key: "a",
        label: "Change the list",
        async run() {
          await hold;
          return "refresh";
        },
      },
    ],
    async extra(_host, _data, _command, key) {
      if (key.name !== "e") return false;
      await hold;
      return "refresh";
    },
  });
  await screen.enter();
  return {
    screen,
    done,
    selected,
    change: (next: string[]) => {
      rows = next;
    },
    /** Lets the next loads wait until the returned function is called. */
    slow: () => {
      let release = () => {};
      hold = new Promise((resolve) => {
        release = () => resolve();
      });
      return release;
    },
    down: () => screen.key({ kind: "move", delta: 1 }, press("j")),
    doIt: () => screen.key({ kind: "insert", text: "x" }, press("x")),
    /** Presses `a`, whose action asks for a new load, or `e`, a key the section takes itself. */
    ask: (key: "a" | "e") => screen.key({ kind: "insert", text: key }, press(key)),
    loads: () => loads,
    shown: () => screen.view(120, 20).map(stripAnsi).join("\n"),
  };
}

describe("the selected row of a list that changes", () => {
  it("stays the same one when rows appear above it or change places", async () => {
    const { change, down, doIt, done, shown } = await openList(["Ada", "Ben", "Cy"]);
    await down();
    expect(shown()).toContain("About Ben");
    change(["New", "Ada", "Ben", "Cy"]);
    await doIt();
    expect(shown()).toContain("About Ben");
    change(["Cy", "Ben", "Ada"]);
    expect(shown()).toContain("About Ben");
    await doIt();
    await down();
    await doIt();
    expect(done).toEqual(["Ben", "Ben", "Ada"]);
  });

  it("gives way to its neighbour when it is gone, and a key meant for it does nothing", async () => {
    const { change, down, doIt, done, shown } = await openList(["Ada", "Ben", "Cy"]);
    await down();
    shown();
    change(["Ada", "Cy"]);
    await doIt();
    expect(done).toEqual([]);
    expect(shown()).toContain("About Cy");
    await doIt();
    expect(done).toEqual(["Cy"]);
  });

  it("is announced once, and again after the section was left and opened again", async () => {
    const { screen, selected, shown, down } = await openList(["Ada", "Ben"]);
    await down();
    shown();
    shown();
    expect(selected).toEqual(["Ada", "Ben"]);
    screen.leave();
    const entering = screen.enter();
    shown();
    await entering;
    shown();
    expect(selected).toEqual(["Ada", "Ben", "Ben"]);
  });
});

describe("a list that takes long to load", () => {
  it("shows nothing of a load that ends after the section was left", async () => {
    const { screen, slow, selected } = await openList(["Ada"]);
    screen.leave();
    const release = slow();
    const entering = screen.enter();
    screen.leave();
    release();
    await entering;
    expect(selected).toEqual(["Ada"]);
    await screen.reload();
    expect(selected).toEqual(["Ada"]);
  });

  it.each(["a", "e"] as const)("is loaded after %s, but not once it was left", async (key) => {
    const { screen, slow, ask, loads } = await openList(["Ada"]);
    await ask(key);
    expect(loads()).toBe(2);
    const release = slow();
    const asking = ask(key);
    await new Promise((resolve) => setTimeout(resolve, 0));
    screen.leave();
    release();
    await asking;
    expect(loads()).toBe(2);
  });
});
