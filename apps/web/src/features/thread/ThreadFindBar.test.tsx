import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThreadFindBar } from "./ThreadFindBar";

const TRANSCRIPT =
  '<section class="turn" aria-label="You"><div class="turn__body"><div class="user-msg">export the ledger</div></div></section>' +
  '<section class="turn turn--agent" aria-label="Assistant"><div class="turn__body"><div class="prose">The ledger is exported. Budget unchanged.</div></div></section>' +
  '<div class="notice">Budget notice</div>';

let transcript: HTMLDivElement;
const scrollIntoView = vi.fn();
const originalScrollIntoView = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView",
);

beforeEach(() => {
  scrollIntoView.mockReset();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    value: scrollIntoView,
    configurable: true,
    writable: true,
  });
  transcript = document.createElement("div");
  transcript.innerHTML = TRANSCRIPT;
  document.body.append(transcript);
});

afterEach(() => {
  cleanup();
  transcript.remove();
  vi.restoreAllMocks();
  if (originalScrollIntoView === undefined) {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  } else {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
  }
});

function agentTurn(text: string): HTMLElement {
  const section = document.createElement("section");
  section.className = "turn turn--agent";
  section.innerHTML = `<div class="turn__body"><div class="prose">${text}</div></div>`;
  return section;
}

function mountBar(close = vi.fn()) {
  const scroller = { current: transcript };
  const view = render(<ThreadFindBar scroller={scroller} close={close} />);
  const input = screen.getByRole("textbox", { name: "Find in thread" });
  return { ...view, close, input };
}

function type(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

function current() {
  return [...transcript.querySelectorAll("[data-find-current]")];
}

describe("ThreadFindBar", () => {
  it("counts a user message once, so a term in one user message and one reply gives 2 matches", () => {
    const { input } = mountBar();
    type(input, "ledger");
    expect(screen.getByText("1 of 2")).toBeTruthy();
  });

  it("highlights the first match and moves the highlight with Enter", () => {
    const { input } = mountBar();
    type(input, "ledger");
    expect(current().map((element) => element.textContent)).toEqual(["export the ledger"]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("2 of 2")).toBeTruthy();
    expect(current().map((element) => element.textContent)).toEqual([
      "The ledger is exported. Budget unchanged.",
    ]);
  });

  it("clears the previous highlight when the query changes", () => {
    const { input } = mountBar();
    type(input, "ledger");
    expect(current()).toHaveLength(1);
    type(input, "notice");
    expect(current().map((element) => element.textContent)).toEqual(["Budget notice"]);
    expect(transcript.querySelector(".user-msg")?.hasAttribute("data-find-current")).toBe(false);
    type(input, "no such text");
    expect(current()).toEqual([]);
    expect(screen.getByText("No matches")).toBeTruthy();
  });

  it("clears the highlight when the find bar closes", () => {
    const { input, unmount } = mountBar();
    type(input, "ledger");
    expect(current()).toHaveLength(1);
    unmount();
    expect(current()).toEqual([]);
  });

  it("closes on Escape from the input and from any control inside the find bar", () => {
    const { input, close } = mountBar();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);

    const search = screen.getByRole("search", { name: "Find in thread" });
    const buttons = search.querySelectorAll("button");
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      fireEvent.keyDown(button, { key: "Escape" });
    }
    expect(close).toHaveBeenCalledTimes(1 + buttons.length);
  });

  it("returns focus to where it was before the find bar opened", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const { unmount } = mountBar();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Find in thread" }));
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("finds text that streams in after the term was typed", async () => {
    const { input } = mountBar();
    type(input, "quarterly");
    expect(screen.getByText("No matches")).toBeTruthy();

    act(() => {
      transcript.append(agentTurn("The quarterly report is ready."));
    });

    expect(await screen.findByText("1 of 1")).toBeTruthy();
    expect(current().map((element) => element.textContent)).toEqual([
      "The quarterly report is ready.",
    ]);
  });

  it("picks up streamed characters added to an existing node and drops a match that vanished", async () => {
    const turn = agentTurn("The quar");
    transcript.append(turn);
    const { input } = mountBar();
    type(input, "quarterly");
    expect(screen.getByText("No matches")).toBeTruthy();

    const text = turn.querySelector(".prose")?.firstChild as Text;
    act(() => {
      text.data = "The quarterly numbers";
    });
    expect(await screen.findByText("1 of 1")).toBeTruthy();

    act(() => {
      text.data = "Rewritten";
    });
    expect(await screen.findByText("No matches")).toBeTruthy();
    expect(current()).toEqual([]);
  });

  it("does not scroll on a live refresh, only on a term change and on next or previous", async () => {
    const { input } = mountBar();
    type(input, "ledger");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    act(() => {
      transcript.append(agentTurn("More about the ledger."));
    });
    expect(await screen.findByText("1 of 3")).toBeTruthy();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(input, { key: "Enter" });
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    type(input, "budget");
    expect(scrollIntoView).toHaveBeenCalledTimes(3);
  });

  it("keeps the same match current when a match is inserted before it", async () => {
    const { input } = mountBar();
    type(input, "budget");
    expect(screen.getByText("1 of 2")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("2 of 2")).toBeTruthy();
    const marked = current()[0];

    act(() => {
      transcript.prepend(agentTurn("Budget first."));
    });

    expect(await screen.findByText("3 of 3")).toBeTruthy();
    expect(current()).toEqual([marked]);
  });

  it("clamps the current match to the new count when the current one disappears", async () => {
    const extra = agentTurn("Budget again.");
    transcript.append(extra);
    const { input } = mountBar();
    type(input, "budget");
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("3 of 3")).toBeTruthy();

    act(() => {
      extra.remove();
      transcript.querySelector(".notice")?.remove();
    });

    expect(await screen.findByText("1 of 1")).toBeTruthy();
    expect(current().map((element) => element.textContent)).toEqual([
      "The ledger is exported. Budget unchanged.",
    ]);
  });

  it("stops watching the transcript once the bar closes", async () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const { input, unmount } = mountBar();
    type(input, "ledger");
    unmount();
    expect(disconnect).toHaveBeenCalled();

    transcript.append(agentTurn("A late ledger line."));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(current()).toEqual([]);
  });

  it("does not watch the transcript while the term is blank", () => {
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    mountBar();
    expect(observe).not.toHaveBeenCalled();
  });
});
