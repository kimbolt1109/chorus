import { describe, expect, it } from "vitest";

import {
  fenced,
  introduceBlockFormat,
  judgeExample,
  PLAN_EXAMPLE,
  renderBlockFormat,
  RESULT_EXAMPLE,
  VERDICT_EXAMPLE,
} from "./promptBlocks.js";
import { parseTeamBlock, TEAM_BLOCK_SCHEMAS } from "./resultBlocks.js";

describe("fenced", () => {
  it("wraps content in a three-backtick fence with the info string", () => {
    expect(fenced("hello", "text")).toBe("```text\nhello\n```");
  });

  it("uses a longer fence when the content contains a backtick fence", () => {
    const output = fenced("a\n```\nb", "text");
    expect(output.startsWith("````text\n")).toBe(true);
    expect(output.endsWith("\n````")).toBe(true);
  });

  it("grows the fence past the longest backtick run in the content", () => {
    expect(fenced("`````", "").startsWith("``````\n")).toBe(true);
  });
});

describe("renderBlockFormat", () => {
  it("produces a fenced block whose body is the pretty-printed example", () => {
    const text = renderBlockFormat("chorus-judge", { winner: "A" });
    expect(text).toBe('```chorus-judge\n{\n  "winner": "A"\n}\n```');
  });
});

describe("introduceBlockFormat", () => {
  it("names the tag and says the block comes last", () => {
    const text = introduceBlockFormat("chorus-verdict");
    expect(text).toContain("```chorus-verdict");
    expect(text).toContain("Finish your reply");
  });
});

describe("block examples", () => {
  it("validates the plan example against the plan schema", () => {
    const text = renderBlockFormat("chorus-plan", PLAN_EXAMPLE);
    expect(parseTeamBlock(text, "chorus-plan", TEAM_BLOCK_SCHEMAS["chorus-plan"]).ok).toBe(true);
  });

  it("keeps plan example dependencies pointing at earlier tasks only", () => {
    const seen = new Set<string>();
    for (const task of PLAN_EXAMPLE.tasks) {
      for (const dependency of task.dependsOn) expect(seen.has(dependency)).toBe(true);
      seen.add(task.id);
    }
  });

  it("validates the result example against the result schema", () => {
    const text = renderBlockFormat("chorus-result", RESULT_EXAMPLE);
    expect(parseTeamBlock(text, "chorus-result", TEAM_BLOCK_SCHEMAS["chorus-result"]).ok).toBe(
      true,
    );
  });

  it("validates the verdict example against the verdict schema", () => {
    const text = renderBlockFormat("chorus-verdict", VERDICT_EXAMPLE);
    expect(parseTeamBlock(text, "chorus-verdict", TEAM_BLOCK_SCHEMAS["chorus-verdict"]).ok).toBe(
      true,
    );
  });

  it("builds a judge example with the given winner that validates", () => {
    const text = renderBlockFormat("chorus-judge", judgeExample("B"));
    const parsed = parseTeamBlock(text, "chorus-judge", TEAM_BLOCK_SCHEMAS["chorus-judge"]);
    expect(parsed.ok && parsed.value.winner).toBe("B");
  });
});
