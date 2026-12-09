import { TypedHandoffSchema, type CompletedHandoff } from "@chorus/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { ChiefMessage, SpecialistReply } from "./HandoffThread";

afterEach(cleanup);

const providers = createDemoData().shell.providers;
const NOW = Date.parse("2026-12-09T12:00:00.000Z");

const handoff = TypedHandoffSchema.parse({
  id: "h1",
  fromLayer: "chief",
  toLayer: "specialist",
  fromRole: "chief",
  toRole: "coder",
  objective: "Add the drain guard to the websocket pump.",
  assignee: { profileId: "claude", model: "opus-5.5" },
  writeBoundary: { mode: "isolated_worktree", allowedPaths: [], forbiddenPaths: [".git/"] },
  acceptanceChecks: ["pnpm run test passes", "No change under packages/core"],
  createdAt: "2026-12-09T11:50:00.000Z",
});

function finished(violations: CompletedHandoff["violations"], from = handoff): CompletedHandoff {
  return { handoff: from, completedAt: "2026-12-09T11:55:00.000Z", violations };
}

describe("ChiefMessage", () => {
  it("reads as the Chief to a specialist on a model, with the objective, boundary and checks", () => {
    render(<ChiefMessage handoff={handoff} providers={providers} now={NOW} />);
    expect(screen.getByText("Chief")).toBeTruthy();
    expect(screen.getByText("to")).toBeTruthy();
    expect(screen.getByText("Coder")).toBeTruthy();
    expect(screen.getByText("opus-5.5 on Claude")).toBeTruthy();
    expect(screen.getByText("Add the drain guard to the websocket pump.")).toBeTruthy();
    expect(screen.getByText("Isolated worktree")).toBeTruthy();
    expect(screen.getByText("2 checks")).toBeTruthy();
    expect(screen.getByText("10m ago")).toBeTruthy();
  });

  it("says no model was named yet when the handoff has no assignee", () => {
    render(
      <ChiefMessage handoff={{ ...handoff, assignee: null }} providers={providers} now={NOW} />,
    );
    expect(screen.getByText("No model assigned yet")).toBeTruthy();
  });
});

describe("SpecialistReply", () => {
  it("ticks a handoff that stayed inside its boundary", () => {
    render(<SpecialistReply entry={finished([])} providers={providers} now={NOW} />);
    expect(screen.getByText("Stayed inside its boundary")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Clean" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Paths outside the boundary" })).toBeNull();
    expect(screen.getByText("5m ago")).toBeTruthy();
  });

  it("counts the paths a specialist touched outside its boundary and lists them with the reason", () => {
    render(
      <SpecialistReply
        entry={finished([
          { path: "apps/server/src/api/rpcRouter.ts", reason: "outside_scope" },
          { path: ".git/hooks/pre-commit", reason: "forbidden" },
        ])}
        providers={providers}
        now={NOW}
      />,
    );
    expect(screen.getByText("Touched 2 paths outside it")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Boundary warning" })).toBeTruthy();
    const paths = screen.getByRole("list", { name: "Paths outside the boundary" });
    expect(within(paths).getByText("apps/server/src/api/rpcRouter.ts")).toBeTruthy();
    expect(within(paths).getByText("Outside its scope")).toBeTruthy();
    expect(within(paths).getByText(".git/hooks/pre-commit")).toBeTruthy();
    expect(within(paths).getByText("Forbidden path")).toBeTruthy();
  });

  it("names one path in the singular and folds a long list into a count", () => {
    const many = Array.from({ length: 8 }, (_, index) => ({
      path: `src/file${index}.ts`,
      reason: "read_only" as const,
    }));
    const { unmount } = render(
      <SpecialistReply entry={finished(many.slice(0, 1))} providers={providers} now={NOW} />,
    );
    expect(screen.getByText("Touched 1 path outside it")).toBeTruthy();
    unmount();

    render(<SpecialistReply entry={finished(many)} providers={providers} now={NOW} />);
    expect(screen.getByText("Touched 8 paths outside it")).toBeTruthy();
    const paths = screen.getByRole("list", { name: "Paths outside the boundary" });
    expect(within(paths).getAllByRole("listitem")).toHaveLength(7);
    expect(within(paths).getByText("2 more paths")).toBeTruthy();
  });

  it("still replies when the handoff named no model", () => {
    render(
      <SpecialistReply
        entry={finished([], { ...handoff, assignee: null })}
        providers={providers}
        now={NOW}
      />,
    );
    expect(screen.getByText("Stayed inside its boundary")).toBeTruthy();
  });
});
