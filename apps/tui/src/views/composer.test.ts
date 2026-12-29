import { describe, expect, it } from "vitest";

import { stripAnsi, visibleWidth } from "@/ui/ansi.js";
import { foldPaste } from "@/ui/paste.js";
import { createTheme } from "@/ui/theme.js";
import { createTextInput } from "@/ui/textInput.js";
import { renderComposer, SLASH_COMMANDS, type ComposerOptions } from "./composer.js";

const theme = createTheme({ noColor: true });

function options(overrides: Partial<ComposerOptions> = {}): ComposerOptions {
  return {
    width: 60,
    styler: theme.styler,
    palette: theme.palette,
    glyphs: theme.glyphs,
    draft: createTextInput(),
    title: "Thread",
    model: "claude-opus-5",
    provider: "Claude Code",
    effort: "high",
    mode: "ask",
    branch: null,
    tokens: null,
    busy: false,
    slashIndex: 0,
    ...overrides,
  };
}

function plain(lines: string[]): string[] {
  return lines.map((line) => stripAnsi(line));
}

describe("boxed composer", () => {
  it("draws a heavy double frame of the requested width with the title in the top edge", () => {
    const { lines } = renderComposer(options());
    for (const line of lines) expect(visibleWidth(line)).toBe(60);
    const text = plain(lines);
    expect(text[0]).toMatch(/^╔═ Thread ═+╗$/u);
    expect(text[text.length - 1]).toMatch(/^╚═.*╝$/u);
    for (const row of text.slice(1, -1)) {
      expect(row.startsWith("║")).toBe(true);
      expect(row.endsWith("║")).toBe(true);
    }
  });

  it("shows the placeholder when the draft is empty", () => {
    const text = plain(renderComposer(options()).lines).join("\n");
    expect(text).toContain("Ask anything…");
  });

  it("shows the typed draft and puts the caret after it", () => {
    const draft = createTextInput("Build the thing");
    const { lines, cursorRow, cursorCol } = renderComposer(options({ draft }));
    const row = plain(lines)[cursorRow] ?? "";
    expect(row).toContain("Build the thing");
    expect(row[cursorCol - 2]).toBe("g");
  });

  it("puts mode, model, provider and effort in the bottom edge", () => {
    const rows = plain(renderComposer(options()).lines);
    const bottom = rows[rows.length - 1] ?? "";
    expect(bottom.startsWith("╚═ ask · claude-opus-5 · Claude Code · high ═")).toBe(true);
    expect(bottom.endsWith("╝")).toBe(true);
  });

  it("says in the bottom edge that the thread is light", () => {
    const rows = plain(renderComposer(options({ light: true })).lines);
    expect(rows.at(-1)).toContain("ask · light · claude-opus-5 · Claude Code");
  });

  it("puts the context usage on the right of the bottom edge", () => {
    const rows = plain(
      renderComposer(
        options({
          tokens: {
            inputTokens: 1200,
            outputTokens: 300,
            contextTokens: 1500,
            contextWindow: 3000,
          },
        }),
      ).lines,
    );
    const bottom = rows[rows.length - 1] ?? "";
    expect(bottom).toContain("2k/3k ╝");
  });

  it("draws folded pastes and attachments as chips above the draft", () => {
    const { lines } = renderComposer(
      options({
        pastes: [foldPaste("line\n".repeat(8), []).entry],
        attachments: [
          {
            id: "a1",
            kind: "image",
            name: "shot.png",
            mime: "image/png",
            path: "/tmp/shot.png",
            bytes: 10,
          },
        ],
      }),
    );
    const text = plain(lines).join("\n");
    expect(text).toContain("[Image #1] shot.png");
    expect(text).toContain("[Pasted text #1 +9 lines]");
  });

  it("floats the slash menu above the frame", () => {
    const { lines, cursorRow } = renderComposer(options({ draft: createTextInput("/pl") }));
    const text = plain(lines);
    expect(text.slice(0, cursorRow).join("\n")).toContain("/plan");
    expect(text[cursorRow]).toContain("/pl");
  });

  it("shows a hint line below the box when one is given", () => {
    const { lines } = renderComposer(options({ hint: "Pick a provider first." }));
    expect(plain(lines).join("\n")).toContain("Pick a provider first.");
  });

  it("lists /exit and /quit as aliases", () => {
    const names = SLASH_COMMANDS.map((command) => command.name);
    expect(names).toContain("/exit");
    expect(names).toContain("/quit");
  });
});
