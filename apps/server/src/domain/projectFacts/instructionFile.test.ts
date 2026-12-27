import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { chooseInstructionFile } from "./instructionFile.js";
import type { InstructionFile } from "./projectFactsPorts.js";

const file = (name: string, text: string | null | "link"): InstructionFile =>
  text === null
    ? { state: "missing" }
    : text === "link"
      ? { state: "refused", reason: `${name} is a link` }
      : { state: "found", name, bytes: Buffer.from(text) };
const choose = (agents: string | null, claude: string | null) =>
  chooseInstructionFile(file("AGENTS.md", agents), file("CLAUDE.md", claude));

describe("chooseInstructionFile", () => {
  it("takes the file that is there", () => {
    expect(choose(null, "# Rules\n")).toMatchObject({ name: "CLAUDE.md", note: null });
    expect(choose("# Rules\n", null)).toMatchObject({
      name: "AGENTS.md",
      note: expect.stringMatching(/Claude Code.*CLAUDE\.md.*@AGENTS\.md/) as string,
    });
  });

  it("offers AGENTS.md when there is none, and says how Claude Code reads it", () => {
    expect(choose(null, null)).toMatchObject({
      name: "AGENTS.md",
      bytes: null,
      text: "",
      note: expect.stringMatching(/Claude Code.*CLAUDE\.md.*@AGENTS\.md/) as string,
    });
  });

  it.each([
    ["@AGENTS.md\n\n## Notes\n"],
    ["Read @./agents.md, then go on.\n"],
    ["AGENTS.md"],
    ["\uFEFF@AGENTS.md"],
  ])("takes AGENTS.md when CLAUDE.md imports it: %j", (claude) => {
    expect(choose("# Rules\n", claude)).toMatchObject({ name: "AGENTS.md", note: null });
  });

  it("takes CLAUDE.md when AGENTS.md points at it", () => {
    expect(choose("@CLAUDE.md\n", "# Rules\n")).toMatchObject({ name: "CLAUDE.md", note: null });
  });

  it.each([
    ["the name alone", "See AGENTS.md.\n"],
    ["a code span", "Write `@AGENTS.md` here.\n"],
    ["a code block", "```\n@AGENTS.md\n```\n"],
    ["a comment", "<!--\n@AGENTS.md\n-->\n"],
    ["another file", "@docs/AGENTS.md\n@AGENTS.mdx\n"],
  ])("does not take %s for an import, and says who misses the line", (_name, claude) => {
    expect(choose("# Rules\n", claude)).toMatchObject({
      name: "AGENTS.md",
      note: expect.stringMatching(/CLAUDE\.md does not import AGENTS\.md/) as string,
    });
  });

  it("stays with the file that already holds the facts", () => {
    expect(choose("# Rules\n", "## Project facts\n- One.\n")).toMatchObject({
      name: "CLAUDE.md",
      note: expect.stringMatching(/AGENTS\.md does not import CLAUDE\.md/) as string,
    });
    expect(choose("## Project facts\n", "## Project facts\n")).toMatchObject({ name: "AGENTS.md" });
  });

  it("takes the plain file when the other one is a link", () => {
    expect(choose("# Rules\n", "link")).toMatchObject({ name: "AGENTS.md", note: null });
    expect(choose("link", "# Rules\n")).toMatchObject({ name: "CLAUDE.md", note: null });
  });

  it("refuses when only a link is there, or the text cannot be read for sure", () => {
    expect(() => choose(null, "link")).toThrow(ValidationError);
    expect(() => choose("link", "link")).toThrow("AGENTS.md is a link");
    const old: InstructionFile = {
      state: "found",
      name: "CLAUDE.md",
      bytes: Buffer.from("für", "latin1"),
    };
    expect(() => chooseInstructionFile(file("AGENTS.md", null), old)).toThrow(/UTF-8/);
    expect(chooseInstructionFile(file("AGENTS.md", "# Rules\n"), old).name).toBe("AGENTS.md");
  });
});
