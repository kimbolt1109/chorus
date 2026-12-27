import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { ProjectActions } from "@/features/shell/ProjectActions";

import { buttonNamed, factProposal, mountFacts } from "./facts.fixtures";

afterEach(cleanup);

const PROJECT = createDemoData().shell.projects[0]!;
const OLD = {
  file: "CLAUDE.md",
  source: "- The dev port is 4173. (2026-01-02)",
  text: "The dev port is 4173.",
  addedOn: "2026-01-02",
  isOld: true,
};
const UNDATED = {
  file: "CLAUDE.md",
  source: "- Use pnpm.",
  text: "Use pnpm.",
  addedOn: null,
  isOld: false,
};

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
    expect(await answer("projectFacts.list", { result: { facts: [OLD, UNDATED] } })).toEqual({
      projectId: PROJECT.id,
    });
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
    await answer("projectFacts.list", { result: { facts: [OLD, UNDATED] } });
    await user.click(buttonNamed("Remove: The dev port is 4173."));

    const change = { type: "remove", file: "CLAUDE.md", source: OLD.source };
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
    await answer("projectFacts.list", { result: { facts: [UNDATED] } });
    expect(screen.queryByText("The dev port is 4173.")).toBeNull();
    expect(screen.getByText("Use pnpm.")).toBeTruthy();
  });

  it("names the file of each fact when both hold some, and removes it from that one", async () => {
    const { user, answer } = await openFacts();
    const shared = { ...UNDATED, file: "AGENTS.md" };
    await answer("projectFacts.list", { result: { facts: [shared, OLD, UNDATED] } });
    const agents = screen.getByRole("region", { name: "In AGENTS.md" });
    const claude = screen.getByRole("region", { name: "In CLAUDE.md" });
    expect(within(agents).getAllByRole("listitem")).toHaveLength(1);
    expect(within(claude).getAllByRole("listitem")).toHaveLength(2);

    await user.click(within(claude).getByRole("button", { name: "Remove: Use pnpm." }));
    const shown = factProposal("", { lines: [{ kind: "removed", text: UNDATED.source }] });
    expect(await answer("projectFacts.propose", { result: shown })).toMatchObject({
      change: { type: "remove", file: "CLAUDE.md", source: UNDATED.source },
    });
  });

  it("can be confirmed again after a removal that failed", async () => {
    const { user, answer } = await openFacts();
    await answer("projectFacts.list", { result: { facts: [OLD] } });
    await user.click(buttonNamed("Remove: The dev port is 4173."));
    const shown = factProposal("", { lines: [{ kind: "removed", text: OLD.source }] });
    await answer("projectFacts.propose", { result: shown });
    await user.click(buttonNamed("Remove from CLAUDE.md"));
    await answer("projectFacts.apply", { error: "CLAUDE.md may be open in another program." });
    await answer("projectFacts.propose", { result: shown });
    await waitFor(() => expect(buttonNamed("Remove from CLAUDE.md").disabled).toBe(false), {
      timeout: 3_000,
    });
  });

  it("reads the file again when a removal that was cancelled too late is written", async () => {
    const { user, answer } = await openFacts();
    await answer("projectFacts.list", { result: { facts: [OLD, UNDATED] } });
    await user.click(buttonNamed("Remove: The dev port is 4173."));
    const shown = factProposal("", { lines: [{ kind: "removed", text: OLD.source }] });
    await answer("projectFacts.propose", { result: shown });
    await user.click(buttonNamed("Remove from CLAUDE.md"));
    await user.click(screen.getByRole("button", { name: /^Cancel/ }));
    await answer("projectFacts.list", { result: { facts: [OLD, UNDATED] } });
    await answer("projectFacts.apply", { result: { status: "written", file: "CLAUDE.md" } });
    expect(screen.getByText("Removed from CLAUDE.md")).toBeTruthy();
    expect(screen.getByText("Use pnpm.")).toBeTruthy();
    await answer("projectFacts.list", { result: { facts: [UNDATED] } });
    expect(screen.queryByText("The dev port is 4173.")).toBeNull();
  });

  it("offers no removal on a device that may only read", async () => {
    const { answer } = await openFacts(false);
    await answer("projectFacts.list", { result: { facts: [OLD] } });
    expect(screen.getByText("The dev port is 4173.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  });

  it("says how to add the first one, and what went wrong when the file cannot be read", async () => {
    const { answer } = await openFacts();
    await answer("projectFacts.list", { result: { facts: [] } });
    expect(screen.getByText(/Remember this/)).toBeTruthy();
    cleanup();

    const other = await openFacts();
    await other.answer("projectFacts.list", { error: "CLAUDE.md is a link to another file." });
    expect(screen.getByRole("alert").textContent).toContain("CLAUDE.md is a link");
  });
});
