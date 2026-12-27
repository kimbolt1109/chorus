import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { ProjectActions } from "@/features/shell/ProjectActions";

import { buttonNamed, factProposal, mountFacts } from "./facts.fixtures";

afterEach(cleanup);

const PROJECT = createDemoData().shell.projects[0]!;
const OLD = {
  source: "- The dev port is 4173. (2026-01-02)",
  text: "The dev port is 4173.",
  addedOn: "2026-01-02",
  isOld: true,
};
const UNDATED = { source: "- Use pnpm.", text: "Use pnpm.", addedOn: null, isOld: false };

async function openFacts(may = true) {
  const rig = mountFacts(<ProjectActions project={PROJECT} />);
  await rig.user.click(buttonNamed("Project options"));
  await rig.user.click(screen.getByRole("menuitem", { name: "Project facts" }));
  await rig.answer("devices.access", { result: { filesystemWrite: may } });
  return rig;
}

describe("the facts of a project", () => {
  it("shows them with their dates and marks the old ones", async () => {
    const { answer } = await openFacts();
    expect(
      await answer("projectFacts.list", { result: { file: "CLAUDE.md", facts: [OLD, UNDATED] } }),
    ).toEqual({ projectId: PROJECT.id });
    const dialog = screen.getByRole("dialog", { name: "Project facts" });
    const [old, undated] = within(dialog).getAllByRole("listitem");
    expect(old?.textContent).toContain("The dev port is 4173.");
    expect(old?.querySelector("time")?.dateTime).toBe("2026-01-02");
    expect(old?.textContent).toContain("Check whether this still holds");
    expect(undated?.textContent).toContain("No date");
    expect(undated?.textContent).not.toContain("still holds");
  });

  it("removes one only after showing what goes and a confirmation", async () => {
    const { user, answer, sent } = await openFacts();
    await answer("projectFacts.list", { result: { file: "CLAUDE.md", facts: [OLD, UNDATED] } });
    await user.click(buttonNamed("Remove: The dev port is 4173."));

    const change = { type: "remove", source: OLD.source };
    const shown = factProposal("", { lines: [{ kind: "removed", text: OLD.source }] });
    expect(await answer("projectFacts.propose", { result: shown })).toEqual({
      projectId: PROJECT.id,
      change,
    });
    expect(screen.getByText(OLD.source)).toBeTruthy();
    expect(sent("projectFacts.apply")).toBe(0);

    await user.click(buttonNamed("Remove from CLAUDE.md"));
    expect(
      await answer("projectFacts.apply", { result: { status: "written", file: "CLAUDE.md" } }),
    ).toEqual({ projectId: PROJECT.id, change, revision: shown.revision });
    await answer("projectFacts.list", { result: { file: "CLAUDE.md", facts: [UNDATED] } });
    expect(screen.queryByText("The dev port is 4173.")).toBeNull();
    expect(screen.getByText("Use pnpm.")).toBeTruthy();
  });

  it("offers no removal on a device that may only read", async () => {
    const { answer } = await openFacts(false);
    await answer("projectFacts.list", { result: { file: "CLAUDE.md", facts: [OLD] } });
    expect(screen.getByText("The dev port is 4173.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  });

  it("says how to add the first one, and what went wrong when the file cannot be read", async () => {
    const { answer } = await openFacts();
    await answer("projectFacts.list", { result: { file: null, facts: [] } });
    expect(screen.getByText(/Remember this/)).toBeTruthy();
    cleanup();

    const other = await openFacts();
    await other.answer("projectFacts.list", { error: "CLAUDE.md is a link to another file." });
    expect(screen.getByRole("alert").textContent).toContain("CLAUDE.md is a link");
  });
});
