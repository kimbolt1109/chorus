import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { earlierRoundFixture } from "./council.fixtures";
import { critiqueView, leadingLabel } from "./councilView";
import { Answers, CrossCheck, Verification } from "./Evidence";

afterEach(cleanup);

describe("the answers of a decided council", () => {
  it("are those of the round the chair decided on, not of a later one", () => {
    render(<Answers council={earlierRoundFixture({ passed: true })} providers={[]} />);

    expect(screen.queryByText(/Second draft/)).toBeNull();
    expect(screen.getByText("Ranked first by 2")).toBeTruthy();
    expect(screen.getAllByText("Won verification")).toHaveLength(1);
  });
});

describe("the cross-check and verification of a decided council", () => {
  it("rank the answers as the chair's round did, not as a later one did", () => {
    const council = earlierRoundFixture({ passed: true });
    render(<CrossCheck council={council} providers={[]} />);
    const decided = screen.getAllByText(/ ranked . first/).map((node) => node.textContent);
    cleanup();

    render(<CrossCheck council={{ ...council, status: "answering" }} providers={[]} />);
    const latest = screen.getAllByText(/ ranked . first/).map((node) => node.textContent);

    expect(decided).toEqual(
      council.critiques
        .filter((critique) => critique.round === 1)
        .sort((a, b) => a.label.localeCompare(b.label))
        .map((critique) => critiqueView(critique).title),
    );
    expect(latest).not.toEqual(decided);
  });

  it("give the verdict on the chair's round", () => {
    render(<Verification council={earlierRoundFixture({ passed: true })} providers={[]} />);

    expect(screen.getByText(/passed with 90 of 100/)).toBeTruthy();
    expect(screen.queryByText(/40 of 100/)).toBeNull();
  });

  it("name the answer that led the chair's round when the verdict named no winner", () => {
    const council = earlierRoundFixture();
    const verifications = council.verifications.map((entry) => ({
      ...entry,
      block: { ...entry.block, winningLabel: null },
    }));
    const [led, ledLater] = [leadingLabel(council, 1), leadingLabel(council, 2)];
    expect(led).not.toBeNull();
    expect(ledLater).not.toBe(led);

    render(<Verification council={{ ...council, verifications }} providers={[]} />);

    expect(screen.getByText(`Answer ${led} against the plan's checks`)).toBeTruthy();
  });
});
