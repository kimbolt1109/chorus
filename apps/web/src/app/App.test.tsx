import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { navigate } from "@/features/routing/routes";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { demo, mockDisplayMode, mount, resetApp } from "./App.fixtures";

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});
afterEach(() => {
  resetApp();
  if (vi.isFakeTimers()) {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it("renders the app shell landmark and real quota and progress data in demo mode", async () => {
  demo();
  expect(screen.getByRole("main", { name: "Uriel" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Start a new thread" })).toBeTruthy();
  const meters = await screen.findAllByRole("meter");
  expect(meters.map((meter) => meter.getAttribute("aria-valuenow"))).toEqual(["62", "31", "84"]);
  expect(await screen.findByText("2 of 7")).toBeTruthy();
  expect(screen.getByRole("link", { name: /Replay harness.*Needs approval/ })).toBeTruthy();
});

it("collapses and reopens the sidebar and right panel from their controls", async () => {
  const user = demo();
  const project = await screen.findByRole("button", { name: /ledgerline/ });
  await user.click(project);
  expect(project.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("link", { name: /reconciled exports/ })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  const expand = screen.getByRole("button", { name: "Expand sidebar" });
  expect(document.activeElement).toBe(expand);
  await user.click(expand);
  expect(screen.getByRole("navigation", { name: "Threads and team runs" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Right panel" }));
  expect(screen.getByRole("complementary", { name: "Right panel" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Close right panel" }));
  expect(screen.queryByRole("complementary", { name: "Right panel" })).toBeNull();
});

it("finds threads by a word-start acronym and follows the selected result with Enter", async () => {
  const user = demo();
  await screen.findByRole("link", { name: /Replay harness/ });
  await user.keyboard("{Control>}k{/Control}");
  const dialog = screen.getByRole("dialog", { name: "Command palette" });
  const search = within(dialog).getByRole("combobox");
  expect(document.activeElement).toBe(search);
  await user.type(search, "rhcf");
  const results = within(dialog).getAllByRole("option");
  expect(results).toHaveLength(1);
  expect(results[0]?.textContent).toContain("Replay harness");
  expect(results[0]?.getAttribute("aria-selected")).toBe("true");
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(location.pathname).toBe("/t/replay-harness");
  expect(new URLSearchParams(location.search).has("demo")).toBe(true);
});

it("moves through the palette results and restores focus on Escape", async () => {
  const user = demo();
  const trigger = screen.getByRole("button", { name: "Search or run a command" });
  await user.click(trigger);
  const search = screen.getByRole("combobox");
  const first = search.getAttribute("aria-activedescendant");
  await user.keyboard("{ArrowDown}");
  expect(search.getAttribute("aria-activedescendant")).not.toBe(first);
  await user.keyboard("{ArrowUp}");
  expect(search.getAttribute("aria-activedescendant")).toBe(first);
  await user.keyboard("{Tab}{Tab}");
  expect(screen.getByRole("button", { name: /Actions/ }).getAttribute("aria-pressed")).toBe("true");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("returns to the main pane after a palette navigation on a narrow viewport", async () => {
  mockDisplayMode({ compact: true });
  const user = demo();
  await user.click(screen.getByRole("button", { name: "Expand sidebar" }));
  await screen.findByRole("link", { name: /Replay harness/ });
  await user.click(screen.getByRole("button", { name: "Search or run a command" }));
  await user.type(screen.getByRole("combobox"), "replay harness");
  await user.keyboard("{Enter}");
  expect(location.pathname).toBe("/t/replay-harness");
  expect(screen.queryByRole("complementary", { name: "Projects and runs" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Expand sidebar" }));
});

it("restores focus to the topbar toggle when a pathname change closes the compact sidebar", async () => {
  mockDisplayMode({ compact: true });
  const user = demo();
  await user.click(screen.getByRole("button", { name: "Expand sidebar" }));
  const settings = screen.getByRole("link", { name: "Settings" });
  act(() => settings.focus());
  expect(document.activeElement).toBe(settings);
  act(() => navigate("/settings/providers"));
  expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Expand sidebar" }));
});

it("restores focus to the topbar toggle after the palette closes its sidebar trigger", async () => {
  const user = demo();
  await user.click(screen.getByRole("button", { name: "Search or run a command" }));
  await user.type(screen.getByRole("combobox"), "toggle sidebar");
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Expand sidebar" }));
});

it("toggles and persists the theme from the sidebar and command palette", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const user = demo();
  // The default preference follows the system, which happy-dom reports as light.
  const toggle = await screen.findByRole("button", { name: "Switch to dark theme" });
  expect(document.documentElement.dataset.theme).toBeUndefined();
  await user.click(toggle);
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(localStorage.getItem("chorus.theme")).toBe("dark");
  await user.keyboard("{Meta>}k{/Meta}");
  const search = screen.getByRole("combobox");
  await user.type(search, "toggle theme");
  await user.keyboard("{Enter}");
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(localStorage.getItem("chorus.theme")).toBe("light");
});

it("announces when the connection is reconnecting", () => {
  const { client, socket } = rpcFixture();
  mount(client);
  act(() => socket().open());
  act(() => socket().close(1006));
  expect(screen.getByRole("status", { name: "Connection status" }).textContent).toBe(
    "Reconnecting to Uriel…",
  );
});

it("prompts the user to reopen Uriel after an unauthorized close", async () => {
  const { client, socket } = rpcFixture();
  mount(client);
  act(() => socket().close(4401));
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Connection status" }).textContent).toBe(
      "Reopen Uriel from its launcher",
    ),
  );
});

it("keeps the connection live region mounted when the visual banner moves between panes", async () => {
  mockDisplayMode({ compact: true });
  const { client, socket } = rpcFixture();
  mount(client);
  act(() => socket().close(4401));
  const region = screen.getByRole("status", { name: "Connection status" });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Expand sidebar" }));
  const sidebar = screen.getByRole("complementary", { name: "Projects and runs" });
  expect(
    within(sidebar).getByText("Reopen Uriel from its launcher").getAttribute("aria-hidden"),
  ).toBe("true");
  expect(screen.getByRole("status", { name: "Connection status" })).toBe(region);
});

it.each([
  [
    "/t/missing",
    "thread",
    "This thread is no longer available.",
    "Can't load this thread right now. Retrying…",
  ],
  [
    "/team/missing",
    "team",
    "This team run is no longer available.",
    "Can't load this team run right now. Retrying…",
  ],
] as const)(
  "distinguishes a failing topic and a removed topic on %s",
  async (path, kind, removed, retrying) => {
    history.replaceState(null, "", path);
    vi.useFakeTimers();
    const { client, frames, socket } = rpcFixture();
    mount(client);
    act(() => socket().open());
    // The team view is a lazy chunk; its subscription starts once the chunk has loaded.
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const subscription = () => {
      const frame = frames.findLast((entry) => entry.t === "sub" && entry.topic.kind === kind);
      if (frame?.t !== "sub") throw new Error("Missing " + kind + " subscription");
      return frame.id;
    };
    act(() => socket().receive({ t: "subend", sub: subscription(), reason: "error" }));
    expect(screen.getByText(retrying)).toBeTruthy();
    act(() => vi.advanceTimersByTime(1_000));
    act(() => socket().receive({ t: "subend", sub: subscription(), reason: "removed" }));
    expect(screen.getByText(removed)).toBeTruthy();
  },
);

it("shows a not-found empty state for unknown paths and links back home", async () => {
  const user = demo("/unknown?demo");
  expect(screen.getByRole("heading", { name: "Page not found", level: 2 })).toBeTruthy();
  await user.click(screen.getByRole("link", { name: "Back to Uriel" }));
  expect(await screen.findByRole("heading", { name: "What do you want done?" })).toBeTruthy();
});

it("renders the component sheet at the developer route", () => {
  demo("/dev/components?demo");
  expect(screen.getByRole("heading", { name: "Studio components" })).toBeTruthy();
  expect(screen.getAllByRole("meter")).toHaveLength(3);
  expect(screen.getByRole("button", { name: "Open dialog" })).toBeTruthy();
});
