import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CodeBlock } from "./CodeBlock";
import * as highlighter from "./shikiHighlighter";
import { languageForPath, normalizeLanguage } from "./shikiHighlighter";

vi.mock("./shikiHighlighter", { spy: true });

afterEach(cleanup);

describe("CodeBlock & shikiHighlighter", () => {
  it("normalizes common language aliases and file extensions", () => {
    expect(normalizeLanguage("ts")).toBe("typescript");
    expect(normalizeLanguage("ps1")).toBe("powershell");
    expect(normalizeLanguage("unknown-lang")).toBeNull();
    expect(languageForPath("apps/server/src/index.ts")).toBe("typescript");
    expect(languageForPath("README.md")).toBe("markdown");
    expect(languageForPath("Makefile")).toBeNull();
  });

  it("renders code immediately and copies on click", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(<CodeBlock code="const x = 1;" language="ts" />);
    expect(screen.getByText("typescript")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenCalledWith("const x = 1;");
  });
});

describe("CodeBlock while its code is being written", () => {
  const highlight = vi.mocked(highlighter.highlightCode);
  const asked = () => highlight.mock.calls.map(([code]) => code);
  const shown = () => document.querySelector("pre")?.textContent;
  const colored = () => document.querySelector(".line")?.textContent;
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  beforeEach(() => {
    vi.useFakeTimers();
    highlight.mockReset();
    highlight.mockImplementation((code) =>
      Promise.resolve(`<pre><code><span class="line">${code}</span></code></pre>`),
    );
  });
  afterEach(() => {
    highlight.mockReset();
    vi.useRealTimers();
  });

  it("colors at most twice a second and shows every new character at once", async () => {
    const view = render(<CodeBlock code="a" language="ts" />);
    await pass(0);
    expect(colored()).toBe("a");

    let code = "a";
    for (let i = 0; i < 19; i++) {
      code += "b";
      view.rerender(<CodeBlock code={code} language="ts" />);
      expect(shown()).toBe(code);
      expect(colored()).not.toBeUndefined();
      await pass(50);
    }
    expect(asked()).toHaveLength(2);

    await pass(500);
    expect(colored()).toBe(code);
    expect(shown()).toBe(code);
    await pass(5_000);
    expect(asked()).toHaveLength(3);
  });

  it("colors a finished block once and other code right away", async () => {
    const view = render(<CodeBlock code="one" language="ts" />);
    await pass(0);
    view.rerender(<CodeBlock code="two" language="ts" />);
    expect(shown()).toBe("two");
    await pass(0);
    expect(colored()).toBe("two");
    view.rerender(<CodeBlock code="two" language="py" />);
    await pass(0);
    expect(highlight.mock.calls).toEqual([
      ["one", "typescript"],
      ["two", "typescript"],
      ["two", "python"],
    ]);
  });

  it("ignores colors that arrive after those of newer code", async () => {
    const answers = new Map<string, (html: string) => void>();
    highlight.mockImplementation((code) => new Promise((done) => answers.set(code, done)));
    const answer = (code: string) =>
      act(async () =>
        answers.get(code)?.(`<pre><code><span class="line">${code}</span></code></pre>`),
      );
    const view = render(<CodeBlock code="old" language="ts" />);
    view.rerender(<CodeBlock code="new" language="ts" />);
    await answer("new");
    await answer("old");

    expect(colored()).toBe("new");
    expect(shown()).toBe("new");
  });

  it("shows plain text when the code cannot be colored", async () => {
    highlight.mockResolvedValue(null);
    render(<CodeBlock code="const x = 1;" language="ts" />);
    await pass(0);
    expect(colored()).toBeUndefined();
    expect(shown()).toBe("const x = 1;");
  });
});
