import type { RequestDecision, RequestState, RuntimeRequest } from "@chorus/core";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { isDenied, RequestCard } from "./RequestCard";

afterEach(cleanup);

const APPROVAL: RuntimeRequest = {
  kind: "approval",
  id: "req-1",
  subject: "command",
  title: "Run a command",
  detail: "rm -rf ./dist",
  options: [
    { id: "yes", label: "Yes, run it", kind: "allow_once" },
    { id: "always", label: "Always allow rm", kind: "allow_always" },
    { id: "no", label: "Deny", kind: "reject_once" },
  ],
  openedAt: "2026-12-06T10:00:00.000Z",
};

// Each button shows its shortcut key, so its accessible name is "label key".
const NAME_YES = "Yes, run it Y";
const NAME_ALWAYS = "Always allow rm A";
const NAME_DENY = "Deny N";

function aState(request: RuntimeRequest, patch: Partial<RequestState> = {}): RequestState {
  return {
    threadId: "t1",
    runId: "r1",
    request,
    status: "open",
    decision: null,
    resolvedAt: null,
    ...patch,
  };
}

function Harness({
  request,
  onDecide,
}: {
  request: RequestState;
  onDecide(d: RequestDecision): void;
}) {
  const [state, setState] = useState(request);
  return (
    <RequestCard
      request={state}
      busy={false}
      onDecide={(decision) => {
        onDecide(decision);
        setState({
          ...state,
          status: "answered",
          decision,
          resolvedAt: "2026-12-06T10:00:01.000Z",
        });
      }}
    />
  );
}

describe("RequestCard", () => {
  it("shows the command and uses the provider's own option labels", () => {
    render(<Harness request={aState(APPROVAL)} onDecide={() => {}} />);

    expect(screen.getByText("Run a command")).toBeTruthy();
    expect(screen.getByText("rm -rf ./dist")).toBeTruthy();
    expect(screen.getByRole("button", { name: NAME_YES })).toBeTruthy();
    expect(screen.getByRole("button", { name: NAME_ALWAYS })).toBeTruthy();
    expect(screen.getByRole("button", { name: NAME_DENY })).toBeTruthy();
  });

  it("sends the chosen provider option id unchanged", async () => {
    const decisions: RequestDecision[] = [];
    render(<Harness request={aState(APPROVAL)} onDecide={(d) => decisions.push(d)} />);

    await userEvent.click(screen.getByRole("button", { name: NAME_ALWAYS }));

    expect(decisions).toEqual([{ type: "option", optionId: "always" }]);
  });

  it("collapses to a one-line verdict after a decision", async () => {
    render(<Harness request={aState(APPROVAL)} onDecide={() => {}} />);

    await userEvent.click(screen.getByRole("button", { name: NAME_DENY }));

    expect(screen.getByText("Denied")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("submits answers for a multi-select question joined with commas", async () => {
    const question: RuntimeRequest = {
      kind: "question",
      id: "q1",
      title: "Which checks should run?",
      questions: [
        {
          id: "pick",
          prompt: "Pick checks",
          choices: ["lint", "test"],
          multiSelect: true,
          allowFreeText: true,
        },
      ],
      openedAt: "2026-12-06T10:00:00.000Z",
    };
    const decisions: RequestDecision[] = [];
    render(<Harness request={aState(question)} onDecide={(d) => decisions.push(d)} />);
    const user = userEvent.setup();

    await user.click(screen.getByLabelText("lint"));
    await user.click(screen.getByLabelText("test"));
    await user.type(screen.getByLabelText("Other: Pick checks"), "e2e");
    await user.click(screen.getByRole("button", { name: "Send answer" }));

    expect(decisions).toEqual([{ type: "answers", answers: { pick: "lint, test, e2e" } }]);
  });

  it("does not submit a question until it has an answer", async () => {
    const question: RuntimeRequest = {
      kind: "question",
      id: "q1",
      title: "Pick one",
      questions: [
        {
          id: "pick",
          prompt: "Pick one",
          choices: ["a", "b"],
          multiSelect: false,
          allowFreeText: false,
        },
      ],
      openedAt: "2026-12-06T10:00:00.000Z",
    };
    const decisions: RequestDecision[] = [];
    render(<Harness request={aState(question)} onDecide={(d) => decisions.push(d)} />);

    await userEvent.click(screen.getByRole("button", { name: "Send answer" }));

    expect(decisions).toEqual([]);
  });
});

describe("isDenied", () => {
  it("is true for a decline and for a reject option", () => {
    expect(isDenied(aState(APPROVAL, { status: "answered", decision: { type: "decline" } }))).toBe(
      true,
    );
    expect(
      isDenied(
        aState(APPROVAL, { status: "answered", decision: { type: "option", optionId: "no" } }),
      ),
    ).toBe(true);
  });

  it("is false for an allow option", () => {
    expect(
      isDenied(
        aState(APPROVAL, { status: "answered", decision: { type: "option", optionId: "yes" } }),
      ),
    ).toBe(false);
  });

  it("treats an unanswered, closed request as denied", () => {
    expect(isDenied(aState(APPROVAL, { status: "cancelled" }))).toBe(true);
  });
});
