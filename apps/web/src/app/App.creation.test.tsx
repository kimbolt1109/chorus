import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { demo, mockDisplayMode, mountWithShell, resetApp } from "./App.fixtures";

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});
afterEach(resetApp);

const tabBinding = "{Control>}{Alt>}n{/Alt}{/Control}";
const standaloneBinding = "{Control>}n{/Control}";

it.each([
  {
    mode: "browser tab",
    standalone: false,
    active: tabBinding,
    inactive: standaloneBinding,
    keys: ["Ctrl", "Alt", "N"],
    aria: "Control+Alt+N",
  },
  {
    mode: "standalone app",
    standalone: true,
    active: standaloneBinding,
    inactive: tabBinding,
    keys: ["Ctrl", "N"],
    aria: "Control+N",
  },
])(
  "opens New thread and shows its active shortcut in a $mode",
  async ({ standalone, active, inactive, keys, aria }) => {
    mockDisplayMode({ standalone });
    const user = demo();
    await screen.findByRole("link", { name: /Replay harness/ });
    const keyHints = (element: HTMLElement) =>
      [...element.querySelectorAll("kbd")].map((key) => key.textContent);
    const rail = screen.getByRole("button", { name: "New thread" });
    expect(rail.getAttribute("aria-keyshortcuts")).toBe(aria);
    expect(keyHints(rail)).toEqual(keys);
    const composer = screen.getByRole("button", { name: /^More options/ });
    expect(composer.getAttribute("aria-keyshortcuts")).toBe(aria);
    await user.keyboard("{Control>}k{/Control}");
    const palette = screen.getByRole("dialog", { name: "Command palette" });
    await user.type(within(palette).getByRole("combobox"), "new thread");
    expect(keyHints(within(palette).getByRole("option", { selected: true }))).toEqual(keys);
    await user.keyboard("{Escape}");
    await user.keyboard(inactive);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.keyboard(active);
    const dialog = screen.getByRole("dialog", { name: "New thread" });
    expect(within(dialog).getByRole("button", { name: /^Model/ }).textContent).toContain(
      "opus-5.5",
    );
    await user.click(within(dialog).getByRole("button", { name: "Create thread" }));
    // The demo now creates threads, so the dialog closes on the new thread.
    await waitFor(() => expect(location.pathname).toMatch(/^\/t\/demo-thread-\d+$/));
    expect(screen.queryByRole("dialog", { name: "New thread" })).toBeNull();
  },
);

it("keeps the pending new thread dialog open through global palette and settings shortcuts", async () => {
  mockDisplayMode();
  const { shell, socket, frame, user } = mountWithShell();
  const example = shell.threads[0];
  if (!example) throw new Error("No demo thread");
  await user.keyboard(tabBinding);
  const dialog = screen.getByRole("dialog", { name: "New thread" });
  await user.selectOptions(within(dialog).getByLabelText("Project"), "ledgerline");
  await user.click(within(dialog).getByRole("button", { name: /^Model/ }));
  await user.type(screen.getByRole("combobox", { name: "Search models" }), "gpt-6.2-sol");
  await user.keyboard("{Enter}");
  await user.type(within(dialog).getByLabelText("Title"), "Review new ledger");
  await user.click(within(dialog).getByRole("button", { name: "Create thread" }));
  const request = frame("req");
  expect(request).toMatchObject({
    method: "threads.create",
    params: {
      projectId: "ledgerline",
      profileId: "codex",
      model: { model: "gpt-6.2-sol" },
      mode: "ask",
      title: "Review new ledger",
      worktree: null,
    },
  });
  expect(dialog.querySelector("form")?.getAttribute("aria-busy")).toBe("true");
  await user.keyboard("{Control>}k{/Control}{Control>},{/Control}");
  expect(screen.getByRole("dialog", { name: "New thread" })).toBe(dialog);
  expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  expect(location.pathname).toBe("/");
  act(() =>
    socket().receive({
      t: "res",
      id: request.id,
      ok: true,
      result: {
        ...example,
        id: "new-thread",
        projectId: "ledgerline",
        profileId: "codex",
        title: "Review new ledger",
        status: "idle",
        worktree: null,
      },
    }),
  );
  await waitFor(() => expect(location.pathname).toBe("/t/new-thread"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("adds a project from the sidebar and opens the same form from the palette", async () => {
  const { user, frame, shell, socket } = mountWithShell();
  const template = shell.projects[0];
  if (!template) throw new Error("No demo project");
  await user.click(screen.getByRole("button", { name: "Add project" }));
  const dialog = screen.getByRole("dialog", { name: "Add project" });
  await user.type(within(dialog).getByLabelText("Project folder"), "C:/work/atlas");
  // The name fills itself from the folder; the owner can still replace it.
  expect(within(dialog).getByLabelText("Name")).toHaveProperty("value", "atlas");
  await user.clear(within(dialog).getByLabelText("Name"));
  await user.type(within(dialog).getByLabelText("Name"), "Atlas");
  await user.click(within(dialog).getByRole("button", { name: "Add project" }));
  const request = frame("req");
  expect(request).toMatchObject({
    method: "projects.add",
    params: { path: "C:/work/atlas", name: "Atlas" },
  });
  act(() =>
    socket().receive({
      t: "res",
      id: request.id,
      ok: true,
      result: { ...template, id: "atlas", path: "C:/work/atlas", name: "Atlas" },
    }),
  );
  const notices = screen.getByRole("region", { name: "Notifications" });
  expect(await within(notices).findByText("Project added")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Search or run a command" }));
  await user.type(screen.getByRole("combobox"), "add project");
  await user.keyboard("{Enter}");
  expect(
    within(screen.getByRole("dialog", { name: "Add project" })).getByLabelText("Project folder"),
  ).toBeTruthy();
});

it("starts a team run from the palette and offers the same form in the sidebar", async () => {
  const { user, frame, shell, socket } = mountWithShell();
  const template = shell.teamRuns[0];
  if (!template) throw new Error("No demo team");
  await user.click(screen.getByRole("button", { name: "New team run" }));
  expect(
    within(screen.getByRole("dialog", { name: "New team run" })).getByLabelText("Goal"),
  ).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Search or run a command" }));
  await user.type(screen.getByRole("combobox"), "new team run");
  await user.keyboard("{Enter}");
  const dialog = screen.getByRole("dialog", { name: "New team run" });
  await user.selectOptions(within(dialog).getByLabelText("Project"), "ledgerline");
  await user.type(within(dialog).getByLabelText("Goal"), "Verify ledger exports");
  await user.click(within(dialog).getByRole("button", { name: "Create team run" }));
  const request = frame("req");
  expect(request).toMatchObject({
    method: "teams.create",
    params: { projectId: "ledgerline", goal: "Verify ledger exports" },
  });
  act(() =>
    socket().receive({
      t: "res",
      id: request.id,
      ok: true,
      result: {
        ...template,
        id: "verify-exports",
        projectId: "ledgerline",
        goal: "Verify ledger exports",
        plan: null,
        status: "planning",
      },
    }),
  );
  await waitFor(() => expect(location.pathname).toBe("/team/verify-exports"));
  expect(screen.queryByRole("dialog")).toBeNull();
});
