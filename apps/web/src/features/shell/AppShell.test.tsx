import { DEFAULT_PREFERENCES, type ClientFrame } from "@chorus/core";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { demo, mockDisplayMode, mount, mountWithShell, resetApp } from "@/app/App.fixtures";
import { navigate } from "@/features/routing/routes";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

beforeAll(async () => {
  // These routes are lazy chunks; transform them once up front so no test waits on that first load.
  await Promise.all([
    import("@/features/pair/PairView"),
    import("@/features/settings/SettingsView"),
    import("@/features/team/TeamView"),
  ]);
});

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  resetApp();
});

type Request = Extract<ClientFrame, { t: "req" }>;

it("provides a skip link, prefixes document.title with needs approval, and auto-hides the right panel on team/settings/pair", async () => {
  const user = demo();
  expect(screen.getByRole("link", { name: "Skip to content" }).getAttribute("href")).toBe(
    "#main-content",
  );
  expect(document.getElementById("main-content")?.tagName).toBe("MAIN");
  // The demo shell has a thread waiting on an approval, so the prefix applies.
  await waitFor(() => expect(document.title).toBe("[Needs approval] Uriel"));

  // Open right panel on workspace home
  await user.click(screen.getByRole("button", { name: "Right panel" }));
  expect(screen.getByRole("complementary", { name: "Right panel" })).toBeTruthy();

  // Navigate to a team run -> right panel must auto-hide and document.title updates
  act(() => navigate("/team/ws-backpressure"));
  await waitFor(() => {
    expect(screen.queryByRole("complementary", { name: "Right panel" })).toBeNull();
  });
  expect(document.title).toContain("— Uriel");

  act(() => navigate("/settings"));
  expect(document.title).toBe("[Needs approval] Settings — Uriel");
  expect(screen.queryByRole("complementary", { name: "Right panel" })).toBeNull();

  act(() => navigate("/pair"));
  expect(document.title).toBe("[Needs approval] Pair device — Uriel");
  expect(await screen.findByRole("heading", { name: "Pair this device" })).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Right panel" })).toBeNull();
});

it("opens New team run with Ctrl+Shift+N and resizes the sidebar via keyboard separator", async () => {
  const user = demo();
  await user.keyboard("{Control>}{Shift>}N{/Shift}{/Control}");
  expect(screen.getByRole("dialog", { name: "New team run" })).toBeTruthy();
  await user.keyboard("{Escape}");

  const sep = screen.getByRole("separator", { name: "Resize sidebar" });
  expect(sep.getAttribute("aria-valuenow")).toBe("288");
  fireEvent.keyDown(sep, { key: "ArrowRight" });
  expect(sep.getAttribute("aria-valuenow")).toBe("304");
  fireEvent.keyDown(sep, { key: "ArrowLeft" });
  expect(sep.getAttribute("aria-valuenow")).toBe("288");
});

it("offers an accessible Pair this device link in ConnectionBanner when unauthorized", async () => {
  const { client, socket } = rpcFixture();
  mount(client);
  act(() => socket().close(4401));
  const link = await screen.findByRole("link", { name: "Pair this device" });
  expect(link.getAttribute("href")).toBe("/pair");
});

it("archives a thread with an Undo toast and confirms Delete thread behind a destructive dialog", async () => {
  const { user, frames, socket, shell } = mountWithShell();
  const thread = shell.threads[0]!;
  act(() => navigate("/t/" + thread.id));

  const requests = (method: string): Request[] =>
    frames.filter((frame): frame is Request => frame.t === "req" && frame.method === method);

  await user.click(screen.getByRole("button", { name: "Thread actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Archive" }));
  const archiveReq = requests("threads.update").at(-1)!;
  expect(archiveReq.params).toEqual({ threadId: thread.id, patch: { archived: true } });
  act(() => {
    socket().receive({
      t: "res",
      id: archiveReq.id,
      ok: true,
      result: { ...thread, archived: true },
    });
  });

  const undo = await screen.findByRole("button", { name: "Undo" });
  await user.click(undo);
  const restoreReq = requests("threads.update").at(-1)!;
  expect(restoreReq.params).toEqual({ threadId: thread.id, patch: { archived: false } });
  act(() => {
    socket().receive({
      t: "res",
      id: restoreReq.id,
      ok: true,
      result: { ...thread, archived: false },
    });
  });

  await waitFor(() => expect(location.pathname).toBe("/t/" + thread.id));
  await user.click(screen.getByRole("button", { name: "Thread actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Delete thread" }));

  const dialog = screen.getByRole("dialog", { name: "Delete thread" });
  await user.click(within(dialog).getByRole("button", { name: "Delete thread" }));
  const deleteReq = requests("threads.delete").at(-1)!;
  expect(deleteReq.params).toEqual({ threadId: thread.id });
});

it("cycles focus between the visible regions and skips hidden focusables", async () => {
  demo();
  const sidebar = document.getElementById("chorus-sidebar");
  const main = document.getElementById("main-content");
  expect(sidebar).not.toBeNull();
  expect(main).not.toBeNull();
  expect(sidebar?.getAttribute("tabindex")).toBe("-1");
  expect(document.getElementById("chorus-panel")?.getAttribute("tabindex")).toBe("-1");

  const ghost = document.createElement("div");
  ghost.hidden = true;
  ghost.innerHTML = '<button type="button">Ghost</button>';
  sidebar?.prepend(ghost);

  fireEvent.keyDown(document.body, { key: "F6", code: "F6", ctrlKey: true });
  expect(sidebar?.contains(document.activeElement)).toBe(true);
  expect(document.activeElement?.closest("[hidden]")).toBeNull();

  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "F6",
    code: "F6",
    ctrlKey: true,
  });
  expect(main?.contains(document.activeElement)).toBe(true);
});

function answerPreferences(
  rig: ReturnType<typeof mountWithShell>,
  keybindings: Record<string, string | null>,
) {
  const request = rig.frames.find(
    (frame) => frame.t === "req" && frame.method === "preferences.get",
  );
  expect(request?.t).toBe("req");
  act(() => {
    if (request?.t === "req") {
      rig.socket().receive({
        t: "res",
        id: request.id,
        ok: true,
        result: { ...DEFAULT_PREFERENCES, keybindings },
      });
    }
  });
}

it("shows a rebound shortcut on the sidebar buttons and in their key hints", async () => {
  const rig = mountWithShell();
  answerPreferences(rig, { "palette.open": "Mod+Shift+P", "sidebar.toggle": "Mod+Alt+B" });

  const jump = await screen.findByRole("button", { name: /Search or run a command/ });
  await waitFor(() => expect(jump.getAttribute("aria-keyshortcuts")).toBe("Control+Shift+P"));
  expect([...jump.querySelectorAll("kbd")].map((key) => key.textContent)).toEqual([
    "Ctrl",
    "Shift",
    "P",
  ]);
  expect(
    screen.getByRole("button", { name: "Collapse sidebar" }).getAttribute("aria-keyshortcuts"),
  ).toBe("Control+Alt+B");
});

it("reads a lowercase mod in a saved binding as the platform modifier everywhere", async () => {
  const rig = mountWithShell();
  answerPreferences(rig, { "palette.open": "mod+shift+p", "settings.open": "mod+;" });

  const jump = await screen.findByRole("button", { name: /Search or run a command/ });
  await waitFor(() => expect(jump.getAttribute("aria-keyshortcuts")).toBe("Control+Shift+P"));
  expect([...jump.querySelectorAll("kbd")].map((key) => key.textContent)).toEqual([
    "Ctrl",
    "Shift",
    "P",
  ]);
  const settings = screen.getByRole("link", { name: /Settings/ });
  expect(settings.getAttribute("aria-keyshortcuts")).toBe("Control+;");
  expect([...settings.querySelectorAll("kbd")].map((key) => key.textContent)).toEqual([
    "Ctrl",
    ";",
  ]);
});

it("renders no key hint and no aria-keyshortcuts for an unbound New thread command", async () => {
  const rig = mountWithShell();
  answerPreferences(rig, { "chat.new": null, "usage.open": null });

  await waitFor(() => {
    for (const button of screen.getAllByRole("button", { name: /New thread/ })) {
      expect(button.hasAttribute("aria-keyshortcuts")).toBe(false);
      expect(button.querySelector("kbd")).toBeNull();
    }
  });
  expect(screen.getAllByRole("button", { name: /New thread/ }).length).toBeGreaterThanOrEqual(2);
  const usage = document.querySelector<HTMLElement>('a[href="/usage"]');
  expect(usage).not.toBeNull();
  expect(usage?.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(usage?.querySelector("kbd")).toBeNull();
});

it("closes the rail sheet on a narrow screen with Escape and returns focus to its opener", async () => {
  mockDisplayMode({ compact: true });
  const user = demo();
  await user.click(screen.getByRole("button", { name: "Expand sidebar" }));
  expect(screen.getByRole("complementary", { name: "Projects and runs" })).toBeTruthy();

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("complementary", { name: "Projects and runs" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Expand sidebar" }));
});

it("closes the rail sheet from its scrim", async () => {
  mockDisplayMode({ compact: true });
  const user = demo();
  await user.click(screen.getByRole("button", { name: "Expand sidebar" }));
  const scrim = document.querySelector(".app__scrim");
  expect(scrim).not.toBeNull();

  await user.click(scrim as Element);
  expect(screen.queryByRole("complementary", { name: "Projects and runs" })).toBeNull();
});
