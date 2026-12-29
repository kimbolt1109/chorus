import { describe, expect, it } from "vitest";

import { addFact, hasLine, readFacts, removeFact } from "./factsSection.js";

const LINE = "The dev port is 4173. (2026-12-27)";
const added = (text: string): string | undefined => addFact(text, LINE)?.text;

describe("adding a fact", () => {
  it("puts the heading at the end of a file that has none, after one blank line", () => {
    expect(added("# Rules\n\nUse pnpm.\n")).toBe(
      `# Rules\n\nUse pnpm.\n\n## Project facts\n\n- ${LINE}\n`,
    );
    expect(added("Use pnpm.\n\n")).toBe(`Use pnpm.\n\n## Project facts\n\n- ${LINE}\n`);
  });

  it("starts a new file with the heading", () => {
    expect(added("")).toBe(`## Project facts\n\n- ${LINE}\n`);
  });

  it("goes under the last fact and leaves what follows alone", () => {
    const text = "## Project facts\n\n- One.\n- Two.\n\n## Testing\n\n- Run them.\n";
    expect(added(text)).toBe(
      `## Project facts\n\n- One.\n- Two.\n- ${LINE}\n\n## Testing\n\n- Run them.\n`,
    );
  });

  it("keeps the marker and the indentation the list already has", () => {
    expect(added("## Project facts\n\n  * One.\n")).toBe(
      `## Project facts\n\n  * One.\n  * ${LINE}\n`,
    );
  });

  it.each([
    [
      "## Project facts\n## Testing\nRun them.\n",
      `## Project facts\n\n- ${LINE}\n\n## Testing\nRun them.\n`,
    ],
    [
      "## Project facts\n\n## Testing\nRun them.\n",
      `## Project facts\n\n- ${LINE}\n\n## Testing\nRun them.\n`,
    ],
    [
      "## Project facts\n\nWhat holds today.\n\n## Testing\n",
      `## Project facts\n\nWhat holds today.\n\n- ${LINE}\n\n## Testing\n`,
    ],
  ])("starts the list below the heading and its introduction: %j", (text, expected) => {
    expect(added(text)).toBe(expected);
  });

  it.each([
    ["Windows", "# Rules\r\n\r\n- Use pnpm.\r\n", "\r\n"],
    ["old Mac", "# Rules\r\r- Use pnpm.\r", "\r"],
  ])("keeps %s line endings", (_name, text, end) => {
    expect(added(text)).toBe(text + ["", "## Project facts", "", `- ${LINE}`, ""].join(end));
  });

  it("follows the line above it in a file with mixed line endings", () => {
    const text = "# Rules\n\n## Project facts\r\n\r\n- One.\r\n\n## Testing\n";
    expect(added(text)).toBe(
      `# Rules\n\n## Project facts\r\n\r\n- One.\r\n- ${LINE}\r\n\n## Testing\n`,
    );
  });

  it("leaves a file without a last line ending without one", () => {
    expect(added("Use pnpm.")).toBe(`Use pnpm.\n\n## Project facts\n\n- ${LINE}`);
    expect(added("## Project facts\r\n- One.")).toBe(`## Project facts\r\n- One.\r\n- ${LINE}`);
  });

  it("finds the heading in any level, case and closing form, also after a byte order mark", () => {
    for (const heading of [
      "\uFEFF# Project facts",
      "### PROJECT FACTS ###",
      "Project facts\n---",
    ]) {
      expect(added(`${heading}\n\n- One.\n`)).toBe(`${heading}\n\n- One.\n- ${LINE}\n`);
    }
  });

  it.each([
    ["a code block", "```md\n## Project facts\n- One.\n```\n"],
    ["a comment", "<!--\n## Project facts\n- One.\n-->\n"],
    ["another title", "## Project facts and figures\n- One.\n"],
  ])("does not take %s for the heading", (_name, text) => {
    expect(added(text)).toBe(`${text}\n## Project facts\n\n- ${LINE}\n`);
  });

  it("ends the section at a heading that is underlined", () => {
    const text = "## Project facts\n\n- One.\n\nTesting\n-------\n\n- Run them.\n";
    expect(added(text)).toBe(
      `## Project facts\n\n- One.\n- ${LINE}\n\nTesting\n-------\n\n- Run them.\n`,
    );
  });

  it.each(["```\nnpm start\n", "<!-- old rules\n", "## Project facts\n\n~~~\nnpm start\n"])(
    "refuses a place no agent would read, inside a block that is never closed: %j",
    (text) => {
      expect(addFact(text, LINE)).toBeNull();
    },
  );

  it.each([
    "<!-- END RULES -->",
    "</project-rules>",
    "> Ask Kim before you change this.",
    "1. Read this.",
  ])("takes %j right below the last fact for no part of it", (next) => {
    const text = `## Project facts\n\n- One.\n- Two.\n${next}\n\n## Other\n`;
    expect(readFacts(text).map((fact) => fact.text)).toEqual(["One.", "Two."]);
    expect(removeFact(text, "- Two.")?.text).toBe(
      `## Project facts\n\n- One.\n${next}\n\n## Other\n`,
    );
    expect(added(text)).toBe(
      `## Project facts\n\n- One.\n- Two.\n- ${LINE}\n${next}\n\n## Other\n`,
    );
  });

  it.each(["<!-- END RULES -->", "<!-- /rules -->", "</project-rules>"])(
    "starts the list above %j, which ends the block it stands in",
    (end) => {
      expect(added(`<rules>\n## Project facts\n\n${end}\n`)).toBe(
        `<rules>\n## Project facts\n\n- ${LINE}\n\n${end}\n`,
      );
    },
  );

  it("starts the list below a comment that introduces it", () => {
    expect(added("## Project facts\n<!-- What holds today -->\n")).toBe(
      `## Project facts\n<!-- What holds today -->\n\n- ${LINE}\n`,
    );
  });

  it("still adds to a list above a block that is never closed", () => {
    expect(added("## Project facts\n- One.\n\n```\nnpm start\n")).toBe(
      `## Project facts\n- One.\n- ${LINE}\n\n\`\`\`\nnpm start\n`,
    );
  });

  it("shows the changed lines whole, numbered, with two lines around them", () => {
    const far = "x".repeat(500);
    const edit = addFact(`# Rules\n${far}\n## Project facts\n- One.\n\n## Testing\nRun.\n`, LINE);
    expect(edit).toMatchObject({
      firstLine: 3,
      lines: [
        { kind: "same", text: "## Project facts" },
        { kind: "same", text: "- One." },
        { kind: "added", text: `- ${LINE}` },
        { kind: "same", text: "" },
        { kind: "same", text: "## Testing" },
      ],
    });
    const cut = addFact(`# Rules\n${far}\n## Project facts\n`, LINE);
    expect(cut?.lines[0]?.text).toHaveLength(160);
  });
});

describe("reading facts", () => {
  it("reads each entry with its date, and nothing outside the section", () => {
    const text = [
      "- Not a fact.",
      "## Project facts",
      "Introduction.",
      "- The dev port is 4173. (2026-12-27)",
      "- No date here",
      "  * a detail of it",
      "",
      "  and one more line of it",
      "",
      "Not part of any entry.",
      "- Ends in a number (4173)",
      "- No such day (2026-13-40)",
      "* * *",
      "```",
      "- In a code block.",
      "```",
      "# Testing",
      "- Also not a fact.",
    ].join("\n");
    expect(readFacts(text)).toEqual([
      {
        source: "- The dev port is 4173. (2026-12-27)",
        text: "The dev port is 4173.",
        addedOn: "2026-12-27",
      },
      {
        source: "- No date here\n  * a detail of it\n\n  and one more line of it",
        text: "No date here * a detail of it and one more line of it",
        addedOn: null,
      },
      { source: "- Ends in a number (4173)", text: "Ends in a number (4173)", addedOn: null },
      { source: "- No such day (2026-13-40)", text: "No such day (2026-13-40)", addedOn: null },
    ]);
  });

  it("finds none in a file without the heading", () => {
    expect(readFacts("# Rules\n- Use pnpm.\n")).toEqual([]);
  });
});

describe("removing a fact", () => {
  const TEXT = "## Project facts\r\n\r\n- One.\r\n- Two,\r\n  in two lines.\r\n- Three.\r\n";

  it("takes out exactly its lines", () => {
    const edit = removeFact(TEXT, "- Two,\n  in two lines.");
    expect(edit?.text).toBe("## Project facts\r\n\r\n- One.\r\n- Three.\r\n");
    expect(edit?.lines).toEqual([
      { kind: "same", text: "" },
      { kind: "same", text: "- One." },
      { kind: "removed", text: "- Two," },
      { kind: "removed", text: "  in two lines." },
      { kind: "same", text: "- Three." },
    ]);
  });

  it("gives the file back as it was before the fact was added", () => {
    const edit = addFact(TEXT, LINE);
    expect(removeFact(edit?.text ?? "", `- ${LINE}`)?.text).toBe(TEXT);
  });

  it("finds nothing for a line that is not a fact", () => {
    expect(removeFact(`- Four.\n${TEXT}`, "- Four.")).toBeNull();
    expect(removeFact(TEXT, "- Two,")).toBeNull();
  });
});

it("reads a file with very long lines without hanging", () => {
  const lines = [" ", ".", "`", "#", "- ", "=", "\t#"].map((part) => part.repeat(200_000));
  const text = lines.map((line) => `# x${line}x\n- ${line}x\n${line}x\n`).join("");
  const started = performance.now();
  expect(addFact(`## Project facts\n- One.\n${text}`, LINE)).not.toBeNull();
  expect(hasLine(`## Project facts\n${text}`, "The dev port is 4173.")).toBe(false);
  expect(addFact(`## Project facts\n<!-- ${"end ".repeat(100_000)}\n-->`, LINE)).not.toBeNull();
  expect(addFact(`## Project facts\n<!-- ${"end ".repeat(100_000)}--> x`, LINE)).not.toBeNull();
  expect(performance.now() - started).toBeLessThan(5_000);
});

describe("whether a file already says something", () => {
  it.each([
    "- The dev port is 4173. (2026-01-02)",
    "the  DEV port is 4173",
    "  * The dev port is 4173!",
    "\uFEFFThe dev port is 4173.",
    "## Project facts\n- The dev port\n  is 4173",
  ])("knows the same words: %j", (text) => {
    expect(hasLine(`# Rules\n${text}\n`, "The dev port is 4173.")).toBe(true);
    expect(hasLine(text, "The dev port is 4173.")).toBe(true);
  });

  it("takes a date in the words for a part of them, and not for the day of the fact", () => {
    const text = "## Project facts\n- The certificate expires (2027-03-01) (2026-12-27)\n";
    expect(hasLine(text, "The certificate expires (2027-03-01)")).toBe(true);
    expect(hasLine(text, "The certificate expires (2028-03-01)")).toBe(false);
    expect(
      hasLine("The certificate expires (2027-03-01)", "The certificate expires (2028-03-01)"),
    ).toBe(false);
    expect(readFacts(text)).toMatchObject([
      { text: "The certificate expires (2027-03-01)", addedOn: "2026-12-27" },
    ]);
  });

  it("takes a fact with another number for a new one", () => {
    expect(hasLine("- The dev port is 4173.\n", "The dev port is 5173.")).toBe(false);
    expect(hasLine("- The dev port is 4173 on Linux.\n", "The dev port is 4173.")).toBe(false);
  });
});
