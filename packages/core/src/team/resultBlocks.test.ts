import { describe, expect, it } from "vitest";

import {
  buildRepairPrompt,
  extractFencedBlock,
  parseTeamBlock,
  TEAM_BLOCK_SCHEMAS,
  type TeamBlockTag,
} from "./resultBlocks.js";
import { TaskResultSchema, TeamPlanSchema } from "./teamPlan.js";

const FENCE = "```";
const validResult = {
  summary: "Added the parser",
  filesChanged: ["src/parser.ts"],
  checks: [{ command: "pnpm test", passed: true }],
  openQuestions: [],
};

function block(tag: string, body: string, fence = FENCE): string {
  return `${fence}${tag}\n${body}\n${fence}`;
}

describe("extractFencedBlock", () => {
  it("returns the trimmed content of a matching block", () => {
    const text = `Done.\n\n${block("chorus-result", `\n  {"a": 1}  \n`)}\n`;
    expect(extractFencedBlock(text, "chorus-result")).toBe('{"a": 1}');
  });

  it("returns the last matching block when several are present", () => {
    const text = [block("chorus-result", "first"), "text", block("chorus-result", "second")].join(
      "\n",
    );
    expect(extractFencedBlock(text, "chorus-result")).toBe("second");
  });

  it("accepts extra words after the tag in the info string", () => {
    expect(extractFencedBlock(block("chorus-result json", "{}"), "chorus-result")).toBe("{}");
  });

  it("returns null when no block carries the tag", () => {
    expect(extractFencedBlock(block("json", "{}"), "chorus-result")).toBeNull();
    expect(extractFencedBlock("plain text", "chorus-plan")).toBeNull();
  });

  it("does not treat a longer info word as the tag", () => {
    expect(extractFencedBlock(block("chorus-results", "{}"), "chorus-result")).toBeNull();
  });

  it("ignores blocks of other tags when picking the last one", () => {
    const text = [block("chorus-plan", "plan"), block("chorus-verdict", "verdict")].join("\n");
    expect(extractFencedBlock(text, "chorus-plan")).toBe("plan");
  });

  it("accepts tilde fences", () => {
    expect(extractFencedBlock(block("chorus-judge", "{}", "~~~"), "chorus-judge")).toBe("{}");
  });

  it("accepts a longer fence and keeps shorter fences inside as content", () => {
    const inner = `before\n${FENCE}\nafter`;
    const text = block("chorus-result", inner, "````");
    expect(extractFencedBlock(text, "chorus-result")).toBe(inner);
  });

  it("does not close a backtick fence with a tilde fence", () => {
    const text = `${FENCE}chorus-result\n{}\n~~~\nstill inside\n${FENCE}`;
    expect(extractFencedBlock(text, "chorus-result")).toBe("{}\n~~~\nstill inside");
  });

  it("handles Windows line endings", () => {
    const text = `intro\r\n${FENCE}chorus-verdict\r\n{"x": 1}\r\n${FENCE}\r\n`;
    expect(extractFencedBlock(text, "chorus-verdict")).toBe('{"x": 1}');
  });

  it("ignores a block that is never closed", () => {
    const text = `${block("chorus-result", "closed")}\n${FENCE}chorus-result\nopen forever`;
    expect(extractFencedBlock(text, "chorus-result")).toBe("closed");
  });

  it("ignores a tagged fence that sits inside another fence", () => {
    const text = block("text", block("chorus-result", "{}"), "````");
    expect(extractFencedBlock(text, "chorus-result")).toBeNull();
  });

  it("does not treat inline code on one line as a fence", () => {
    const text = `Use ${FENCE}chorus-result${FENCE} blocks.\n${FENCE}chorus-result\n{}\n${FENCE}`;
    expect(extractFencedBlock(text, "chorus-result")).toBe("{}");
  });

  it("returns an empty string for a block with no content", () => {
    expect(extractFencedBlock(`${FENCE}chorus-result\n${FENCE}`, "chorus-result")).toBe("");
  });
});

describe("parseTeamBlock", () => {
  it("returns the validated value when the block is valid", () => {
    const text = block("chorus-result", JSON.stringify(validResult));
    expect(parseTeamBlock(text, "chorus-result", TaskResultSchema)).toEqual({
      ok: true,
      value: validResult,
    });
  });

  it("reports the missing block by tag", () => {
    expect(parseTeamBlock("nothing here", "chorus-result", TaskResultSchema)).toEqual({
      ok: false,
      reason: "no ```chorus-result block found",
    });
  });

  it("reports invalid JSON with the parser message", () => {
    const result = parseTeamBlock(
      block("chorus-result", "{not json"),
      "chorus-result",
      TaskResultSchema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/^invalid JSON: .+/);
  });

  it("reports an empty block as invalid JSON", () => {
    const result = parseTeamBlock(block("chorus-result", ""), "chorus-result", TaskResultSchema);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/^invalid JSON: /);
  });

  it("reports a schema mismatch with the failing path and message", () => {
    const wrong = { ...validResult, checks: [{ command: "pnpm test", passed: "yes" }] };
    const result = parseTeamBlock(
      block("chorus-result", JSON.stringify(wrong)),
      "chorus-result",
      TaskResultSchema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/^schema mismatch: checks\.0\.passed: .+/);
    }
  });

  it("names the root when the block is not an object", () => {
    const result = parseTeamBlock(block("chorus-result", "[]"), "chorus-result", TaskResultSchema);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/^schema mismatch: \(root\): /);
  });

  it("lists at most 8 issues", () => {
    const text = block("chorus-plan", JSON.stringify({ tasks: [{}] }));
    const result = parseTeamBlock(text, "chorus-plan", TeamPlanSchema);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const issues = result.reason.replace("schema mismatch: ", "").split("; ");
      expect(issues).toHaveLength(8);
    }
  });

  it("validates the last block when an earlier one is invalid", () => {
    const text = [
      block("chorus-result", "{broken"),
      block("chorus-result", JSON.stringify(validResult)),
    ].join("\n");
    expect(parseTeamBlock(text, "chorus-result", TaskResultSchema).ok).toBe(true);
  });
});

describe("TEAM_BLOCK_SCHEMAS", () => {
  it("maps every block tag to the schema of its payload", () => {
    const tags: TeamBlockTag[] = [
      "chorus-plan",
      "chorus-result",
      "chorus-verdict",
      "chorus-judge",
      "chorus-lessons",
    ];
    expect(Object.keys(TEAM_BLOCK_SCHEMAS).sort()).toEqual([...tags].sort());
    expect(TEAM_BLOCK_SCHEMAS["chorus-plan"]).toBe(TeamPlanSchema);
    expect(TEAM_BLOCK_SCHEMAS["chorus-result"]).toBe(TaskResultSchema);
  });
});

describe("buildRepairPrompt", () => {
  it("names the tag and the reason and asks for only the corrected block", () => {
    const prompt = buildRepairPrompt("chorus-verdict", "invalid JSON: Unexpected end");
    expect(prompt).toContain("```chorus-verdict");
    expect(prompt).toContain("invalid JSON: Unexpected end");
    expect(prompt).toContain("did not contain a valid");
    expect(prompt).toContain("ONLY the corrected");
  });
});
