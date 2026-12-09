import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { GettingStarted } from "./GettingStarted";
import { aShell, anAgent } from "./onboarding.fixtures";

afterEach(cleanup);

const CLAUDE_READY = anAgent("Claude Code", "claude", { installed: true, signedIn: "yes" });

function renderHome(shell: Parameters<typeof GettingStarted>[0]["shell"]) {
  const actions = { newThread: vi.fn(), addProject: vi.fn() };
  render(<GettingStarted shell={shell} newThreadShortcut="" {...actions} />);
  return actions;
}

describe("GettingStarted", () => {
  it("walks a first run through project, agent and first thread", async () => {
    const actions = renderHome(aShell([]));

    expect(screen.getByRole("heading", { name: "Start a new thread", level: 2 })).toBeTruthy();
    const steps = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(steps.map((step) => within(step).getByRole("heading").textContent)).toEqual([
      "Add a project",
      "Connect a coding agent",
      "Describe a task",
    ]);
    expect(screen.getByText(/Install Claude Code, Codex, OpenCode or Antigravity/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Provider settings" }).getAttribute("href")).toContain(
      "/settings/providers",
    );
    expect(screen.getByText(/New threads start in Ask mode/)).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Add project" }));
    await userEvent.click(screen.getByRole("button", { name: "New thread" }));
    expect(actions.addProject).toHaveBeenCalledOnce();
    expect(actions.newThread).toHaveBeenCalledOnce();
  });

  it("marks finished steps done and names an agent that needs signing in", () => {
    renderHome(aShell([anAgent("Codex", "codex", { installed: true, signedIn: "no" })], 1));

    expect(screen.getByRole("heading", { name: "Add a project (done)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add project" })).toBeNull();
    expect(screen.getByText(/Codex is installed but signed out/)).toBeTruthy();
  });

  it("becomes Today once a project and an agent are ready", () => {
    const { client } = rpcFixture();
    const actions = { newThread: vi.fn(), addProject: vi.fn() };
    try {
      render(
        <RpcProvider client={client}>
          <GettingStarted shell={aShell([CLAUDE_READY], 1)} newThreadShortcut="" {...actions} />
        </RpcProvider>,
      );
      expect(
        screen.getByRole("heading", { name: "What do you want done?", level: 1 }),
      ).toBeTruthy();
      expect(screen.queryByRole("list")).toBeNull();
      expect(screen.getByRole("textbox", { name: "What do you want done?" })).toBeTruthy();
    } finally {
      cleanup();
      client.close();
    }
  });
});
