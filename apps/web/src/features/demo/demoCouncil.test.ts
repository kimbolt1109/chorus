import type { Council } from "@chorus/core";
import { CouncilSchema } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { demoCouncilCall, demoCouncilGroups } from "./demoCouncil";

const START = 1_700_000_000_000;

function get(key: object, id: string, now: number): Council {
  return (demoCouncilCall("councils.get", { councilId: id }, key, now) as { council: Council })
    .council;
}

describe("demo councils", () => {
  it("answers only councils.* methods", () => {
    expect(demoCouncilCall("threads.list", {}, {})).toBeUndefined();
  });

  it("lists a decided council and one that is still verifying, and both match the contract", () => {
    const { councils } = demoCouncilCall("councils.list", {}, {}, START) as { councils: Council[] };
    expect(councils.map((council) => [council.id, council.status])).toEqual([
      ["wal", "decided"],
      ["wal-live", "verifying"],
    ]);
    for (const council of councils) expect(CouncilSchema.safeParse(council).success).toBe(true);
  });

  it("plays a started Fugu council through its phases to a decision", () => {
    const key = {};
    const started = demoCouncilCall(
      "councils.start",
      { question: "Which queue should we use?", format: "fugu" },
      key,
      START,
    ) as Council;
    expect(started.status).toBe("decomposing");
    const seen = [0, 1, 2, 3, 4, 5, 9].map((step) => get(key, started.id, START + step * 2500));
    expect(seen.map((council) => council.status)).toEqual([
      "decomposing",
      "answering",
      "cross_checking",
      "verifying",
      "deciding",
      "decided",
      "decided",
    ]);
    expect(seen[1]?.answers).toHaveLength(0);
    expect(seen[2]?.answers).toHaveLength(3);
    expect(seen[3]?.critiques).toHaveLength(3);
    expect(seen[4]?.verifications).toHaveLength(1);
    expect(seen[5]?.decision).not.toBeNull();
    for (const council of seen) expect(CouncilSchema.safeParse(council).success).toBe(true);
  });

  it("keeps the person's question and skips phases a format does not have", () => {
    const key = {};
    const started = demoCouncilCall(
      "councils.start",
      { question: "Which queue should we use?", format: "quick_poll" },
      key,
      START,
    ) as Council;
    expect(started.question).toBe("Which queue should we use?");
    expect(get(key, started.id, START + 2500).status).toBe("deciding");
    expect(get(key, started.id, START + 5000).critiques).toHaveLength(0);
  });

  it("starts a new round on a follow-up and stops where a cancel left it", () => {
    const key = {};
    const asked = demoCouncilCall(
      "councils.followUp",
      { councilId: "wal", question: "And?" },
      key,
      START,
    ) as Council;
    expect(asked.status).toBe("decomposing");
    expect(asked.round).toBe(2);
    const cancelled = demoCouncilCall(
      "councils.cancel",
      { councilId: "wal" },
      key,
      START + 5000,
    ) as Council;
    expect(cancelled.status).toBe("cancelled");
    expect(get(key, "wal", START + 60_000).status).toBe("cancelled");
  });

  it("offers groups where one cannot run a council", () => {
    expect(demoCouncilGroups().map((group) => group.name)).toEqual([
      "Balanced",
      "Thorough",
      "Economy",
    ]);
  });
});
