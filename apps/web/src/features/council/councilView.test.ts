import { rankCouncilVoices, type Council } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { demoCouncilCall } from "@/features/demo/demoCouncil";

import { earlierRoundFixture } from "./council.fixtures";
import {
  asDecided,
  councilTitle,
  critiqueView,
  decisionChips,
  decisionThreadText,
  formatDuration,
  latestAnswers,
  latestCritiques,
  latestVerification,
  leadingLabel,
  modelLabel,
  prettyModel,
  rankSummary,
  seatChip,
  stagesFor,
  titleCoversQuestion,
  verificationTitle,
  visibleSeats,
  waitingNote,
} from "./councilView";

const { shell } = createDemoData();

function demoCouncil(id: string, key: object = {}): Council {
  const result = demoCouncilCall("councils.get", { councilId: id }, key) as { council: Council };
  return result.council;
}

function seat(council: Council, id: string) {
  const found = council.seats.find((entry) => entry.seatId === id);
  if (found === undefined) throw new Error(`No seat ${id}`);
  return found;
}

describe("councilTitle", () => {
  it("takes the first sentence of the question", () => {
    expect(
      councilTitle("Should the event store move to WAL mode? Writes stall for about 400 ms."),
    ).toBe("Should the event store move to WAL mode?");
  });

  it("drops a closing full stop and joins lines", () => {
    expect(councilTitle("Pick a queue.\nThen explain.")).toBe("Pick a queue");
  });

  it("cuts a long question at a word and says so", () => {
    const title = councilTitle("word ".repeat(40));
    expect(title.length).toBeLessThanOrEqual(90);
    expect(title.endsWith("…")).toBe(true);
  });

  it("knows when the title already says the whole question", () => {
    expect(titleCoversQuestion("Is SQLite enough?")).toBe(true);
    expect(titleCoversQuestion("Is SQLite enough? We have 4 writers.")).toBe(false);
  });
});

describe("model names", () => {
  it("reads an id as a name", () => {
    expect(prettyModel("claude-opus-5.5")).toBe("Claude Opus 5.5");
    expect(prettyModel("DeepSeek-V4.1-Flash")).toBe("DeepSeek V4.1 Flash");
  });

  it("prefers the label the tool lists for the model", () => {
    const providers = structuredClone(shell.providers);
    const claude = providers.find((entry) => entry.profile.id === "claude");
    const listed = claude?.status?.models[0];
    if (listed === undefined) throw new Error("No demo model");
    listed.label = "Opus, the large one";
    expect(modelLabel({ profileId: "claude", model: listed.id }, providers)).toBe(
      "Opus, the large one",
    );
    expect(modelLabel({ profileId: "claude", model: "unlisted-model" }, providers)).toBe(
      "Unlisted Model",
    );
  });
});

describe("stages", () => {
  it("marks every stage of a decided Fugu council done", () => {
    const stages = stagesFor(demoCouncil("wal"));
    expect(stages.map((stage) => stage.label)).toEqual([
      "Answers",
      "Cross-check",
      "Verification",
      "Decision",
    ]);
    expect(stages.every((stage) => stage.state === "done")).toBe(true);
  });

  it("shows the phase that is running and the ones still to come", () => {
    expect(stagesFor(demoCouncil("wal-live")).map((stage) => stage.state)).toEqual([
      "done",
      "done",
      "current",
      "pending",
    ]);
  });

  it("lists only the stages a format has", () => {
    const key = {};
    demoCouncilCall("councils.start", { question: "Pick one", format: "quick_poll" }, key);
    const council = (
      demoCouncilCall("councils.get", { councilId: "demo-3" }, key) as { council: Council }
    ).council;
    expect(stagesFor(council).map((stage) => stage.label)).toEqual(["Answers", "Decision"]);
  });

  it("keeps what was reached when a council is cancelled", () => {
    const key = {};
    demoCouncilCall("councils.cancel", { councilId: "wal-live" }, key);
    const council = demoCouncil("wal-live", key);
    expect(council.status).toBe("cancelled");
    expect(stagesFor(council).map((stage) => stage.state)).toEqual([
      "done",
      "done",
      "pending",
      "pending",
    ]);
  });
});

describe("answers and cross-check", () => {
  const council = demoCouncil("wal");

  it("tells how the other voices ranked each answer", () => {
    const critiques = latestCritiques(council);
    expect(rankSummary("A", critiques)).toBe("Ranked first by 1, second by 1");
    expect(rankSummary("B", critiques)).toBe("Ranked first by 2");
    expect(rankSummary("C", critiques)).toBe("Ranked second by 2");
    expect(rankSummary("Z", critiques)).toBeNull();
  });

  it("names the leading answer as the server and the terminal rank it, and none on a tie", () => {
    const [a, b, c] = latestCritiques(council);
    if (a === undefined || b === undefined || c === undefined) throw new Error("No cross-check");
    const ranks = (critique: typeof a, ...ranking: string[]) => ({
      ...critique,
      block: { ...critique.block, ranking },
    });
    const leads = (...critiques: (typeof a)[]) => leadingLabel({ ...council, critiques });

    expect(leadingLabel(council)).toBe("B");
    expect(leadingLabel(council)).toBe(rankCouncilVoices(council)[0]);
    // A is first once and second once, C is first on the one ballot it is on.
    expect(leads(ranks(b, "C", "A"), ranks(c, "A", "B"))).toBe("C");
    expect(leads(ranks(a, "B", "C"), ranks(b, "A", "C"))).toBeNull();
    expect(leads()).toBeNull();
    expect(leadingLabel(council, council.round + 1)).toBeNull();
  });

  it("keeps one answer per seat, newest round", () => {
    const first = latestAnswers(council)[0];
    if (first === undefined) throw new Error("No answer");
    const later = { ...first, round: 2, block: { ...first.block, position: "Changed." } };
    const answers = latestAnswers({ ...council, answers: [first, later] });
    expect(answers).toHaveLength(1);
    expect(answers[0]?.block.position).toBe("Changed.");
  });

  it("summarises a critique and whether the voice changed its mind", () => {
    const [a, b] = latestCritiques(council).map(critiqueView);
    expect(a?.title).toBe("A ranked B first, then C");
    expect(a?.detail).toBe(
      "Strongest in B: it caps the -wal file at 64 MB. Problem in C: it offers no safe way to back up. Revised answer: ask for the backup change first.",
    );
    expect(a?.chip).toEqual({ text: "Revised its answer", tone: "warn" });
    expect(b?.chip).toEqual({ text: "Held its position", tone: "plain" });
  });
});

describe("the decision", () => {
  it("counts the majority from the dissent and reports the verification", () => {
    const chips = decisionChips(demoCouncil("wal"));
    expect(chips?.agreement.text).toBe("Majority, 2 of 3");
    expect(chips?.confidence.text).toBe("Medium confidence");
    expect(chips?.verification?.text).toBe("Verified, 91 of 100");
    expect(chips?.fallbackChair).toBe(false);
  });

  it("has no chips before there is a decision", () => {
    expect(decisionChips(demoCouncil("wal-live"))).toBeNull();
  });

  it("titles a verification by whether it passed", () => {
    const record = demoCouncil("wal").verifications[0];
    if (record === undefined) throw new Error("No verification");
    expect(verificationTitle(record)).toBe("Answer B passed with 91 of 100");
    const failed = { ...record, block: { ...record.block, passed: false, score: 62 } };
    expect(verificationTitle(failed)).toBe("Answer B needs fixes, 62 of 100");
  });

  it("writes the first message of a thread from the decision", () => {
    const text = decisionThreadText(demoCouncil("wal"));
    expect(text).toContain("Question: Should the event store move to WAL mode?");
    expect(text).toContain("Decision: Yes. Move the event store to WAL");
    expect(text).toContain("Dissent:\n- C: WAL makes copying the file for backup unsafe");
    expect(text).toContain("Next steps:\n- Switch the nightly backup to `VACUUM INTO`");
    expect(decisionThreadText(demoCouncil("wal-live"))).toBeNull();
  });
});

describe("seats", () => {
  const decided = demoCouncil("wal");

  it("times a finished seat", () => {
    expect(seatChip(decided, seat(decided, "seat-voice-a")).text).toBe("Done · 1m 12s");
    expect(seatChip(decided, seat(decided, "seat-voice-b")).text).toBe("Done · 1m 41s");
    expect(seatChip(decided, seat(decided, "seat-voice-c")).text).toBe("Done · 58s");
    expect(seatChip(decided, seat(decided, "seat-verifier")).text).toBe("Done · 34s");
    expect(seatChip(decided, seat(decided, "seat-chair")).text).toBe("Done · 52s");
  });

  it("says what a working or waiting seat is doing", () => {
    const live = demoCouncil("wal-live");
    expect(seatChip(live, seat(live, "seat-verifier"))).toEqual({
      text: "Checking",
      tone: "blue",
    });
    expect(seatChip(live, seat(live, "seat-chair"))).toEqual({ text: "Waiting", tone: "plain" });
  });

  it("leaves out a thinker that is only the chair's own model, until it works", () => {
    expect(visibleSeats(decided).map((entry) => entry.role)).toEqual([
      "voice",
      "voice",
      "voice",
      "verifier",
      "chair",
    ]);
    const key = {};
    demoCouncilCall("councils.start", { question: "Pick one", format: "fugu" }, key);
    const planning = demoCouncil("demo-3", key);
    expect(planning.status).toBe("decomposing");
    expect(visibleSeats(planning)[0]?.role).toBe("thinker");
    expect(seatChip(planning, seat(planning, "seat-thinker")).text).toBe("Planning");
  });

  it("formats durations", () => {
    expect(formatDuration(58_000)).toBe("58s");
    expect(formatDuration(72_000)).toBe("1m 12s");
    expect(formatDuration(3_900_000)).toBe("1h 5m");
  });
});

describe("while the council works", () => {
  it("names the verifier, the leading answer and the number of checks", () => {
    expect(waitingNote(demoCouncil("wal-live"), shell.providers)).toEqual({
      title: "The chair decides after verification",
      sub: "DeepSeek V4.1 Flash is checking answer B against the plan's 3 checks.",
    });
  });

  it("counts only this round's cross-checks on a follow-up", () => {
    const earlier = demoCouncil("wal-live");
    const followUp = { ...earlier, round: earlier.round + 1, status: "cross_checking" as const };

    expect(waitingNote(followUp, shell.providers)?.sub).toMatch(/^0 of \d+ cross-checks are in/);
    expect(waitingNote({ ...followUp, status: "verifying" }, shell.providers)?.sub).toContain(
      "the leading answer",
    );
  });

  it("has nothing to say once it has decided", () => {
    expect(waitingNote(demoCouncil("wal"), shell.providers)).toBeNull();
  });
});

describe("a council decided on an earlier round", () => {
  it("reports the verification of the round the chair read", () => {
    const chips = decisionChips(earlierRoundFixture());
    expect(chips?.verification?.text).toBe("Not verified, 90 of 100");
    expect(chips?.agreement.text).toBe("Majority, 2 of 3");
  });

  it("reads the answers and rankings of that round", () => {
    const council = asDecided(earlierRoundFixture());
    expect(latestAnswers(council).map((answer) => answer.round)).toEqual([1, 1, 1]);
    expect(rankSummary("B", latestCritiques(council))).toBe("Ranked first by 2");
    expect(latestVerification(council)?.round).toBe(1);
  });

  /** Decided on round 2, in which voice C gave no answer. */
  function withoutCInRound2(): Council {
    const council = earlierRoundFixture();
    const { decision } = council;
    if (decision === null) throw new Error("No decision");
    return {
      ...council,
      decision: { ...decision, round: 2, block: { ...decision.block, dissent: [] } },
      answers: council.answers.filter((answer) => answer.round === 1 || answer.label !== "C"),
    };
  }

  const heard = (council: Council) =>
    latestAnswers(asDecided(council)).map((answer) => [answer.label, answer.round]);

  it("leaves out a voice the chair did not hear in the round it decided on", () => {
    const council = withoutCInRound2();

    expect(heard(council)).toEqual([
      ["A", 2],
      ["B", 2],
    ]);
    expect(decisionChips(council)?.agreement.text).toBe("Majority, 2 of 2");
  });

  it("keeps the first round of a debate, which its chair reads beside the second", () => {
    expect(heard({ ...withoutCInRound2(), format: "debate" })).toEqual([
      ["A", 2],
      ["B", 2],
      ["C", 1],
    ]);
  });

  it("claims no verification when the round it decided on was never checked", () => {
    const council = earlierRoundFixture();
    const { decision } = council;
    if (decision === null) throw new Error("No decision");
    const unchecked = {
      ...council,
      decision: { ...decision, round: 2 },
      verifications: council.verifications.slice(0, 1),
    };
    expect(decisionChips(unchecked)?.verification).toBeNull();
  });

  it("shows no ranking from another round when its own was never cross-checked", () => {
    const council = earlierRoundFixture();
    const { decision } = council;
    if (decision === null) throw new Error("No decision");
    const unranked = {
      ...council,
      decision: { ...decision, round: 2 },
      critiques: council.critiques.filter((critique) => critique.round === 1),
    };

    expect(latestCritiques(asDecided(unranked))).toEqual([]);
  });

  it("stays on the latest round while a follow-up runs", () => {
    const running = { ...earlierRoundFixture(), status: "answering" as const };
    expect(asDecided(running)).toBe(running);
    expect(decisionChips(running)?.verification?.text).toBe("Not verified, 40 of 100");
  });
});
