import { OUTPUT_TAIL_CHARS, type TurnItem } from "@chorus/core";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RpcContext } from "@/features/sync/useRpc";
import type { RpcClient, SubscriptionHandlers } from "@/lib/rpc/createRpcClient";

import { CommandCard } from "./CommandCard";
import { FollowStreamContext } from "./useFollowStream";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const running: Extract<TurnItem, { type: "command" }> = {
  id: "c1",
  type: "command",
  status: "running",
  command: "pnpm test",
  outputTruncated: false,
};

/** Shows a running command whose output a test feeds by hand. */
function runCommand(follow: () => void = () => undefined) {
  let output: SubscriptionHandlers["output"];
  const client = {
    subscribe: (_topic: unknown, handlers: SubscriptionHandlers) => {
      output = handlers.output;
      return () => undefined;
    },
  } as unknown as RpcClient;
  const card = (item: typeof running) => (
    <RpcContext.Provider value={{ client, stores: {} as never }}>
      <FollowStreamContext.Provider value={follow}>
        <CommandCard item={item} threadId="t1" />
      </FollowStreamContext.Provider>
    </RpcContext.Provider>
  );
  const view = render(card(running));
  return {
    update: (item: typeof running) => view.rerender(card(item)),
    /** One piece of output, and the tenth of a second in which it is drawn. */
    print: (text: string) =>
      act(() => {
        output?.("append", text);
        vi.advanceTimersByTime(100);
      }),
  };
}

const shown = () => screen.getByLabelText("Command output").textContent ?? "";

/** Gives the output a size: 100 characters to a line of 10 px, in a box 260 px high. */
function measuredOutput() {
  const element = screen.getByLabelText("Command output");
  const height = () => Math.ceil((element.textContent ?? "").length / 100) * 10;
  const end = () => height() - 260;
  let top = end();
  Object.defineProperties(element, {
    clientHeight: { value: 260 },
    scrollHeight: { get: height },
    scrollTop: { get: () => top, set: (to: number) => (top = Math.min(to, end())) },
  });
  return {
    height,
    end,
    top: () => top,
    scrollTo: (to: number) => {
      element.scrollTop = to;
      fireEvent.scroll(element);
    },
  };
}

describe("CommandCard live output", () => {
  it("shows the newest 32 KB of a chatty command, and all it kept on request", () => {
    const command = runCommand();
    command.print("a".repeat(OUTPUT_TAIL_CHARS));
    command.print("END");

    expect(shown()).toHaveLength(32_768);
    expect(shown().endsWith("aEND")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(shown()).toHaveLength(OUTPUT_TAIL_CHARS);
    expect(shown().endsWith("aEND")).toBe(true);
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
    expect(screen.getByText("Showing part of the output")).toBeTruthy();

    command.print("MORE");
    expect(shown().endsWith("ENDMORE")).toBe(true);
    expect(shown()).toHaveLength(OUTPUT_TAIL_CHARS);
  });

  it("keeps the text still under a reader who has scrolled up, until they are back at the end", () => {
    const command = runCommand();
    command.print("a".repeat(32_768) + "b".repeat(1_000));
    const box = measuredOutput();
    box.scrollTo(200);

    command.print("c".repeat(500));
    command.print("d".repeat(500));
    expect(shown()).toBe(
      "a".repeat(31_768) + "b".repeat(1_000) + "c".repeat(500) + "d".repeat(500),
    );
    expect(screen.getByText("Showing the last 33 KB")).toBeTruthy();
    expect(box.top()).toBe(200);

    box.scrollTo(box.end());
    expect(shown()).toHaveLength(32_768);
    expect(shown().endsWith("bc" + "c".repeat(499) + "d".repeat(500))).toBe(true);
    expect(screen.getByText("Showing the last 32 KB")).toBeTruthy();
    expect(box.top()).toBe(box.end());
  });

  it("does not start to cut the text while the reader is looking at its start", () => {
    const command = runCommand();
    command.print("a".repeat(30_000));
    measuredOutput().scrollTo(0);
    command.print("b".repeat(30_000));

    expect(shown()).toBe("a".repeat(30_000) + "b".repeat(30_000));
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
  });

  it("keeps the line the reader is at when they ask for all of the output", () => {
    const command = runCommand();
    command.print("a".repeat(OUTPUT_TAIL_CHARS));
    const box = measuredOutput();
    box.scrollTo(200);
    const below = box.height() - box.top();

    fireEvent.click(screen.getByRole("button", { name: "Show all" }));

    expect(shown()).toHaveLength(OUTPUT_TAIL_CHARS);
    expect(box.height() - box.top()).toBe(below);
  });

  it("offers nothing more for output that is shown whole", () => {
    const command = runCommand();
    command.print("one line");
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
    expect(screen.queryByText("Showing part of the output")).toBeNull();
  });

  it("asks the transcript to keep following each time the live output grows", () => {
    const seen: (string | null | undefined)[] = [];
    const command = runCommand(() =>
      seen.push(document.querySelector(".cmdcard__out")?.textContent),
    );
    command.print("one ");
    command.print("two");

    expect(seen).toEqual(["", "one ", "one two"]);
  });

  it("scrolls its own output to the end once per update, before the transcript follows", () => {
    const steps: string[] = [];
    vi.spyOn(HTMLPreElement.prototype, "scrollTop", "set").mockImplementation(() => {
      steps.push("output");
    });
    const command = runCommand(() => steps.push("transcript"));
    steps.length = 0;
    command.print("one");
    expect(steps).toEqual(["output", "transcript"]);
    vi.restoreAllMocks();
  });

  it("leaves the transcript alone for a command that has ended", () => {
    let calls = 0;
    render(
      <FollowStreamContext.Provider value={() => (calls += 1)}>
        <CommandCard item={{ ...running, status: "completed", outputPreview: "done" }} />
      </FollowStreamContext.Provider>,
    );

    expect(calls).toBe(0);
  });
});
