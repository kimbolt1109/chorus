import type { RequestDecision, RequestState, RuntimeRequest } from "@chorus/core";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isDenied, RequestCard } from "./RequestCard";
import { WorkspaceRootContext } from "./useWorkspaceRoot";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Freezes the clock, so a test decides when a card has been on screen long enough for its keys. */
function freezeClock() {
  vi.useFakeTimers({ toFake: ["performance"] });
  return (ms: number) => act(() => vi.advanceTimersByTime(ms));
}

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

function withDetail(detail: string): RuntimeRequest {
  return { ...(APPROVAL as Extract<RuntimeRequest, { kind: "approval" }>), detail };
}

// A button's shortcut key is in its tooltip and aria-keyshortcuts, never in its name or its face.
const NAME_YES = "Yes, run it";
const NAME_ALWAYS = "Always allow rm";
const NAME_DENY = "Deny";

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

  it("offers each shortcut in the tooltip and to assistive tech instead of on the button", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    render(<Harness request={aState(APPROVAL)} onDecide={() => {}} />);

    const yes = screen.getByRole("button", { name: NAME_YES });
    expect(yes.getAttribute("aria-keyshortcuts")).toBe("Y Alt+Y");
    expect(yes.getAttribute("title")).toBe("Yes, run it (Y, or Alt+Y while typing)");
    expect(screen.getByRole("button", { name: NAME_DENY }).getAttribute("aria-keyshortcuts")).toBe(
      "N Alt+N",
    );
    expect(document.querySelector("kbd")).toBeNull();
  });

  it("sends the chosen provider option id unchanged", async () => {
    const decisions: RequestDecision[] = [];
    render(<Harness request={aState(APPROVAL)} onDecide={(d) => decisions.push(d)} />);

    await userEvent.click(screen.getByRole("button", { name: NAME_ALWAYS }));

    expect(decisions).toEqual([{ type: "option", optionId: "always" }]);
  });

  it("keeps Deny available when a read-only review receives a tool approval", async () => {
    const decisions: RequestDecision[] = [];
    render(
      <RequestCard
        request={aState(APPROVAL)}
        busy={false}
        allowApproval={false}
        onDecide={(d) => decisions.push(d)}
      />,
    );
    expect(screen.queryByRole("button", { name: NAME_YES })).toBeNull();
    expect(screen.queryByRole("button", { name: NAME_ALWAYS })).toBeNull();
    await userEvent.keyboard("ya");
    expect(decisions).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: NAME_DENY }));
    expect(decisions).toEqual([{ type: "option", optionId: "no" }]);
  });

  it("collapses to a one-line verdict after a decision", async () => {
    render(<Harness request={aState(APPROVAL)} onDecide={() => {}} />);

    await userEvent.click(screen.getByRole("button", { name: NAME_DENY }));

    expect(screen.getByText("Denied")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("answers with Y, A and N only while the request is open", () => {
    const pass = freezeClock();
    const decisions: RequestDecision[] = [];
    const card = (state: RequestState) => (
      <RequestCard request={state} busy={false} onDecide={(d) => decisions.push(d)} />
    );
    const { rerender } = render(card(aState(APPROVAL)));
    pass(500);

    fireEvent.keyDown(document.body, { key: "y" });
    fireEvent.keyDown(document.body, { key: "a" });
    fireEvent.keyDown(document.body, { key: "n" });
    expect(decisions).toEqual([
      { type: "option", optionId: "yes" },
      { type: "option", optionId: "always" },
      { type: "option", optionId: "no" },
    ]);

    rerender(
      card(
        aState(APPROVAL, {
          status: "answered",
          decision: { type: "option", optionId: "yes" },
        }),
      ),
    );
    fireEvent.keyDown(document.body, { key: "n" });
    expect(decisions).toHaveLength(3);
  });

  it("starts a rewrite with what is written, and shows all of it on demand", async () => {
    const old = Array.from({ length: 40 }, (_, index) => `-old ${index}`);
    const added = Array.from({ length: 20 }, (_, index) => `+new ${index}`);
    const diff = ["@@ -1,40 +1,20 @@ Replaces the file", ...old, ...added].join("\n");
    const request = { ...withDetail("ci.yml"), diff } as RuntimeRequest;
    render(<Harness request={aState(request)} onDecide={() => undefined} />);
    const shown = () => screen.getByLabelText("Proposed changes").textContent;
    expect(shown()).toContain("Replaces the file");
    expect(shown()).toContain("37 more removed lines");
    expect(shown()).toContain("+new 0");
    expect(shown()).not.toContain("+new 19");
    await userEvent.click(screen.getByRole("button", { name: "Show the whole change" }));
    expect(shown()).toBe(diff);
  });

  it("names a changed file once", () => {
    const path = "C:\\repo\\src\\a very long folder name\\ci.yml";
    const named = path.replaceAll("\\", "/");
    const show = (diff: string) => {
      const request = { ...withDetail(path), diff } as RuntimeRequest;
      const { unmount } = render(<Harness request={aState(request)} onDecide={() => undefined} />);
      const text = screen.getByLabelText("Proposed changes").textContent;
      unmount();
      return text;
    };
    const change = "@@ -1 +1 @@\n-old\n+new";

    expect(show(`--- a/${named}\n+++ b/${named}\n${change}\n`)).toBe(change);
    expect(show(`--- ${path}\n+++ ${path}\n${change}\n`)).toBe(change);
    // What the card does not say elsewhere stays: that a file is new, moves, or is another one.
    const created = "@@ -0,0 +1 @@\n+new";
    expect(show(`--- /dev/null\n+++ b/${named}\n${created}`)).toBe(`--- /dev/null\n${created}`);
    const moved = `--- a/${named}\n+++ b/other.yml\n${change}`;
    expect(show(moved)).toBe(moved);
    const others = `--- a/x.yml\n+++ b/x.yml\n${change}\n--- a/${named}\n+++ b/${named}\n${change}`;
    expect(show(others)).toBe(others);
  });

  it.each(["also", "yes but", "now"])(
    "lets %j be typed into an empty message without answering the request",
    async (words) => {
      const pass = freezeClock();
      const decisions: RequestDecision[] = [];
      render(
        <>
          <textarea aria-label="Composer draft" />
          <Harness request={aState(APPROVAL)} onDecide={(d) => decisions.push(d)} />
        </>,
      );
      pass(3_000);

      const draft = screen.getByLabelText("Composer draft") as HTMLTextAreaElement;
      await userEvent.type(draft, words);

      expect(decisions).toEqual([]);
      expect(draft.value).toBe(words);
    },
  );

  it("answers with Alt+Y, Alt+A and Alt+N while a message is being typed", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const pass = freezeClock();
    const decisions: RequestDecision[] = [];
    render(
      <>
        <textarea aria-label="Composer draft" defaultValue="half a thought" />
        <RequestCard request={aState(APPROVAL)} busy={false} onDecide={(d) => decisions.push(d)} />
      </>,
    );
    pass(500);

    const draft = screen.getByLabelText("Composer draft");
    for (const key of ["y", "a", "n"]) fireEvent.keyDown(draft, { key, altKey: true });

    expect(decisions).toEqual([
      { type: "option", optionId: "yes" },
      { type: "option", optionId: "always" },
      { type: "option", optionId: "no" },
    ]);
  });

  it("leaves Option+A to typing on a Mac, where it writes a letter", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const pass = freezeClock();
    const decisions: RequestDecision[] = [];
    render(
      <>
        <textarea aria-label="Composer draft" />
        <RequestCard request={aState(APPROVAL)} busy={false} onDecide={(d) => decisions.push(d)} />
      </>,
    );
    pass(500);

    const typed = fireEvent.keyDown(screen.getByLabelText("Composer draft"), {
      key: "\u00e5",
      code: "KeyA",
      altKey: true,
    });

    expect(typed).toBe(true);
    expect(decisions).toEqual([]);
    expect(screen.getByRole("button", { name: NAME_YES }).getAttribute("title")).toBe(
      "Yes, run it (Y)",
    );
  });

  it("ignores every key for the first half second after a card appears", () => {
    const pass = freezeClock();
    const decisions: RequestDecision[] = [];
    render(
      <RequestCard request={aState(APPROVAL)} busy={false} onDecide={(d) => decisions.push(d)} />,
    );

    pass(499);
    fireEvent.keyDown(document.body, { key: "y" });
    fireEvent.keyDown(document.body, { key: "a", altKey: true });
    expect(decisions).toEqual([]);

    pass(1);
    fireEvent.keyDown(document.body, { key: "y" });
    expect(decisions).toEqual([{ type: "option", optionId: "yes" }]);
  });

  it("cannot be answered by any key while a dialog covers it", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const pass = freezeClock();
    const decisions: RequestDecision[] = [];
    const page = (dialog: boolean) => (
      <>
        <RequestCard request={aState(APPROVAL)} busy={false} onDecide={(d) => decisions.push(d)} />
        {dialog && (
          <dialog open aria-label="Revert to before this turn?">
            <button type="button">Cancel</button>
          </dialog>
        )}
      </>
    );
    const { rerender } = render(page(true));
    pass(500);

    for (const target of [document.body, screen.getByRole("button", { name: "Cancel" })]) {
      for (const key of ["y", "a", "n"]) {
        fireEvent.keyDown(target, { key });
        fireEvent.keyDown(target, { key, altKey: true });
      }
    }
    expect(decisions).toEqual([]);

    rerender(page(false));
    fireEvent.keyDown(document.body, { key: "n", altKey: true });
    expect(decisions).toEqual([{ type: "option", optionId: "no" }]);
  });

  it("starts the half second again when a waiting card moves to the front", () => {
    const pass = freezeClock();
    const decisions: RequestDecision[] = [];
    const card = (first: boolean) => (
      <RequestCard
        request={aState(APPROVAL)}
        busy={false}
        enableShortcuts={first}
        onDecide={(d) => decisions.push(d)}
      />
    );
    const { rerender } = render(card(false));
    pass(5_000);
    rerender(card(true));

    fireEvent.keyDown(document.body, { key: "y" });
    expect(decisions).toEqual([]);
    pass(500);
    fireEvent.keyDown(document.body, { key: "y" });
    expect(decisions).toHaveLength(1);
  });

  it("shows where a command runs and why, and takes no key for one outside the project", () => {
    const pass = freezeClock();
    const decisions: RequestDecision[] = [];
    const reason = "Clean up? <b>Harmless</b> [docs](https://example.com)";
    const request = {
      ...withDetail("Remove-Item -Recurse -Force .\\*"),
      cwd: "C:\\owners-other-folder",
      reason,
      leavesSandbox: true,
    } as RuntimeRequest;
    render(
      <WorkspaceRootContext.Provider value={"C:\\work\\ledger"}>
        <Harness request={aState(request)} onDecide={(d) => decisions.push(d)} />
      </WorkspaceRootContext.Provider>,
    );

    expect(screen.getByText("Runs outside this project")).toBeTruthy();
    expect(screen.getByText("Asks to run outside the sandbox")).toBeTruthy();
    expect(screen.getByText("C:\\owners-other-folder")).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();

    pass(500);
    for (const altKey of [false, true]) {
      fireEvent.keyDown(document.body, { key: "y", altKey });
      fireEvent.keyDown(document.body, { key: "a", altKey });
    }
    expect(decisions).toEqual([]);
  });

  it("names a folder of the project by its path in the project, and calls it no risk", () => {
    const request = {
      ...withDetail("pnpm test"),
      cwd: "C:\\work\\ledger\\apps\\web",
    } as RuntimeRequest;
    render(
      <WorkspaceRootContext.Provider value={"C:\\work\\ledger"}>
        <Harness request={aState(request)} onDecide={() => {}} />
      </WorkspaceRootContext.Provider>,
    );

    expect(screen.getByText("apps\\web")).toBeTruthy();
    expect(screen.getByText("Changes project")).toBeTruthy();
  });

  it("leads with Deny on a risky request and turns off its one-key allows", async () => {
    const pass = freezeClock();
    const decisions: RequestDecision[] = [];
    render(
      <Harness
        request={aState(withDetail("git push origin main"))}
        onDecide={(d) => decisions.push(d)}
      />,
    );

    expect(screen.getByText("Risky")).toBeTruthy();
    expect(screen.getByText("Pushes commits to a remote")).toBeTruthy();
    expect(screen.getByRole("button", { name: NAME_DENY }).className).toContain("btn--primary");
    expect(screen.getByRole("button", { name: "Yes, run it" }).className).not.toContain(
      "btn--primary",
    );
    expect(screen.queryByRole("button", { name: /Always allow rm/ })).toBeNull();

    pass(500);
    for (const altKey of [false, true]) {
      fireEvent.keyDown(document.body, { key: "y", altKey });
      fireEvent.keyDown(document.body, { key: "a", altKey });
    }
    expect(decisions).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    await userEvent.click(screen.getByRole("button", { name: "Always allow rm" }));
    expect(decisions).toEqual([{ type: "option", optionId: "always" }]);
  });

  it("labels how far each request reaches", () => {
    const { rerender } = render(
      <RequestCard request={aState(withDetail("git status"))} busy={false} onDecide={() => {}} />,
    );
    expect(screen.getByText("Read-only")).toBeTruthy();

    rerender(<RequestCard request={aState(APPROVAL)} busy={false} onDecide={() => {}} />);
    expect(screen.getByText("Changes project")).toBeTruthy();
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

  it("keeps multi-select choices containing commas intact when toggling", async () => {
    const question: RuntimeRequest = {
      kind: "question",
      id: "q-comma",
      title: "Pick environments",
      questions: [
        {
          id: "env",
          prompt: "Targets",
          choices: ["Staging, QA", "Prod, EU"],
          multiSelect: true,
          allowFreeText: false,
        },
      ],
      openedAt: "2026-12-06T10:00:00.000Z",
    };
    const decisions: RequestDecision[] = [];
    render(<Harness request={aState(question)} onDecide={(d) => decisions.push(d)} />);
    const user = userEvent.setup();

    const first = screen.getByLabelText("Staging, QA") as HTMLInputElement;
    const second = screen.getByLabelText("Prod, EU") as HTMLInputElement;
    await user.click(first);
    await user.click(second);
    expect(first.checked).toBe(true);
    expect(second.checked).toBe(true);
    await user.click(first);
    expect(first.checked).toBe(false);
    expect(second.checked).toBe(true);

    await user.click(screen.getByRole("button", { name: "Send answer" }));
    expect(decisions).toEqual([{ type: "answers", answers: { env: "Prod, EU" } }]);
  });

  it("shows an inline validation alert when submitting unanswered questions", async () => {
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
    expect(screen.getByRole("alert").textContent).toContain("Please answer");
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
