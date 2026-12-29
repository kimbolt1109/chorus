import { describe, expect, it } from "vitest";

import { CouncilSchema, type Council } from "./councilModel.js";
import { describeRanking, rankCouncilVoices, scoreVoices } from "./voiceRanking.js";

const at = "2026-12-27T10:00:00.000Z";

interface Ballot {
  readonly label: string;
  readonly block: { readonly ranking: readonly string[] };
}
const ballot = (label: string, ...ranking: string[]): Ballot => ({ label, block: { ranking } });

function permutations(items: readonly string[]): string[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item) =>
    permutations(items.filter((other) => other !== item)).map((rest) => [item, ...rest]),
  );
}

/** Every way `labels` can rank each other. */
function everyRound(labels: readonly string[]): Ballot[][] {
  return labels.reduce<Ballot[][]>(
    (rounds, own) =>
      rounds.flatMap((ballots) =>
        permutations(labels.filter((label) => label !== own)).map((ranking) => [
          ...ballots,
          ballot(own, ...ranking),
        ]),
      ),
    [[]],
  );
}

/** The rule before points were counted per ballot: added up, a tie to the lower label. */
function addedUp(labels: readonly string[], ballots: readonly Ballot[]): string[] {
  const points = (label: string) =>
    ballots.reduce((sum, { block }) => {
      const place = block.ranking.indexOf(label);
      return place === -1 ? sum : sum + block.ranking.length - place;
    }, 0);
  return [...labels].sort((a, b) => points(b) - points(a) || a.localeCompare(b));
}

const order = (labels: readonly string[], ballots: readonly Ballot[]) =>
  scoreVoices(labels, ballots).map((voice) => voice.label);

describe("scoreVoices", () => {
  it.each([[["A", "B"]], [["A", "B", "C"]], [["A", "B", "C", "D"]]])(
    "keeps the order of added points when every ballot of %s is in",
    (labels) => {
      for (const ballots of everyRound(labels)) {
        expect(order(labels, ballots)).toEqual(addedUp(labels, ballots));
      }
    },
  );

  it("does not put a voice first because its own ballot was lost", () => {
    const labels = ["A", "B", "C"];
    // A is ranked twice, B and C once each: adding the points up put A first with 3.
    const ballots = [ballot("B", "C", "A"), ballot("C", "A", "B")];
    expect(addedUp(labels, ballots)[0]).toBe("A");

    expect(scoreVoices(labels, ballots)).toEqual([
      { label: "C", score: 2 },
      { label: "A", score: 1.5 },
      { label: "B", score: 1 },
    ]);
  });

  it("follows the voices when their labels are swapped", () => {
    const labels = ["A", "B", "C", "D"];
    const renamed = new Map([
      ["A", "C"],
      ["B", "D"],
      ["C", "B"],
      ["D", "A"],
    ]);
    const rename = (label: string) => renamed.get(label) ?? label;
    const byLabel = (ballots: readonly Ballot[]) =>
      new Map(scoreVoices(labels, ballots).map((voice) => [voice.label, voice.score]));
    for (const ballots of everyRound(labels).map((round) => round.slice(1))) {
      const swapped = byLabel(
        ballots.map(({ label, block }) => ballot(rename(label), ...block.ranking.map(rename))),
      );
      for (const [label, score] of byLabel(ballots)) {
        expect(swapped.get(rename(label))).toBe(score);
      }
    }
  });

  it("never ranks a voice that was always last above one that was always first", () => {
    const labels = ["A", "B", "C", "D"];
    for (const round of everyRound(labels)) {
      for (const lost of [0, 1, 2, 3]) {
        const ballots = round.filter((_, index) => index !== lost);
        const always = (label: string, place: number) => {
          const places = ballots.map(({ block }) => block.ranking.indexOf(label));
          const seen = places.filter((entry) => entry !== -1);
          return seen.length > 0 && seen.every((entry) => entry === place);
        };
        const ranked = order(labels, ballots);
        for (const first of labels.filter((label) => always(label, 0))) {
          for (const last of labels.filter((label) => always(label, 2))) {
            expect(ranked.indexOf(first)).toBeLessThan(ranked.indexOf(last));
          }
        }
      }
    }
  });

  it("puts a voice nobody ranked last, and breaks a tie by the verified winner", () => {
    const labels = ["A", "B", "C"];
    expect(scoreVoices(labels, [ballot("A", "C", "B")])).toEqual([
      { label: "C", score: 2 },
      { label: "B", score: 1 },
      { label: "A", score: null },
    ]);
    const tied = [ballot("A", "B", "C"), ballot("B", "A", "C"), ballot("C", "A", "B")];
    const level = [ballot("A", "B", "C"), ballot("B", "C", "A"), ballot("C", "A", "B")];
    expect(scoreVoices(labels, level, "B").map((voice) => voice.label)).toEqual(["B", "A", "C"]);
    expect(scoreVoices(labels, tied, "C").at(-1)?.label).toBe("C");
  });

  it("reads a ballot stored before ballots were checked", () => {
    const stored = [ballot("A", "B", "B", "Z")];
    expect(scoreVoices(["A", "B"], stored)).toEqual([
      { label: "B", score: 3 },
      { label: "A", score: null },
    ]);
  });
});

describe("describeRanking", () => {
  const shown = (labels: string[], ...ballots: Ballot[]) =>
    describeRanking(scoreVoices(labels, ballots));

  it("shows a tie as a tie", () => {
    const labels = ["A", "B", "C"];
    expect(shown(labels, ballot("A", "B", "C"), ballot("B", "A", "C"), ballot("C", "A", "B"))).toBe(
      "A > B > C",
    );
    expect(shown(labels, ballot("C", "A", "B"), ballot("C", "B", "A"))).toBeNull();
    expect(
      shown(["A", "B", "C", "D"], ballot("C", "A", "B", "D"), ballot("D", "B", "A", "C")),
    ).toBe("A = B > C = D");
  });

  it("leaves out a voice nobody ranked", () => {
    expect(shown(["A", "B", "C"], ballot("A", "C", "B"))).toBe("C > B");
  });

  it.each([
    ["two answers", ["A", "B"], [ballot("A", "B"), ballot("B", "A")]],
    ["two answers and a lost ballot", ["A", "B"], [ballot("A", "B")]],
    ["no cross-check", ["A", "B", "C"], []],
    [
      "a full circle",
      ["A", "B", "C"],
      [ballot("A", "B", "C"), ballot("B", "C", "A"), ballot("C", "A", "B")],
    ],
  ])("says nothing for %s", (_what, labels, ballots) => {
    expect(shown(labels, ...ballots)).toBeNull();
  });
});

describe("rankCouncilVoices", () => {
  const block = { position: "Yes", confidence: "high" as const, keyPoints: [] };
  const answers = ["A", "B", "C"].flatMap((label) =>
    [1, 2].map((round) => ({ seatId: `s-${label}`, label, round, rawText: "", block, at })),
  );
  const council: Council = CouncilSchema.parse({
    id: "council-1",
    projectId: null,
    question: "Which store?",
    format: "fugu",
    status: "deciding",
    round: 2,
    seats: [],
    answers,
    critiques: [
      { ...ballot("B", "C", "A"), seatId: "s-B", round: 1, rawText: "", at },
      { ...ballot("C", "A", "B"), seatId: "s-C", round: 1, rawText: "", at },
    ].map((critique) => ({
      ...critique,
      block: { ...critique.block, changedPosition: false },
    })),
    verifications: [
      {
        seatId: "s-v",
        round: 2,
        rawText: "",
        block: { passed: false, winningLabel: "C", score: 10 },
        at,
      },
    ],
    createdAt: at,
    updatedAt: at,
  });

  it("orders every voice that answered the round", () => {
    expect(rankCouncilVoices(council, 1)).toEqual(["C", "A", "B"]);
    expect(rankCouncilVoices(council)).toEqual(["C", "A", "B"]);
    expect(rankCouncilVoices({ ...council, verifications: [] })).toEqual(["A", "B", "C"]);
  });
});
