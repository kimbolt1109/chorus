import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { App, createAppClient } from "./App";

const clients: RpcClient[] = [];

function mount(client: RpcClient) {
  clients.push(client);
  render(<App client={client} />);
}

function demo(path = "/?demo") {
  history.replaceState(null, "", path);
  mount(createAppClient());
  return userEvent.setup();
}

afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.close());
  history.replaceState(null, "", "/");
  localStorage.clear();
  document.documentElement.dataset.theme = "dark";
  vi.restoreAllMocks();
});

it("renders the app shell landmark and real quota and progress data in demo mode", async () => {
  demo();
  expect(screen.getByRole("main", { name: "Chorus" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Start a new thread" })).toBeTruthy();
  const meters = await screen.findAllByRole("meter");
  expect(meters.map((meter) => meter.getAttribute("aria-valuenow"))).toEqual(["62", "31", "84"]);
  expect(await screen.findByText("2 of 7 merged")).toBeTruthy();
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

it("finds threads by a fuzzy query and follows the selected result with Enter", async () => {
  const user = demo();
  await screen.findByRole("link", { name: /Replay harness/ });
  await user.keyboard("{Control>}k{/Control}");
  const dialog = screen.getByRole("dialog", { name: "Command palette" });
  const search = within(dialog).getByRole("combobox");
  expect(document.activeElement).toBe(search);
  await user.type(search, "rply hrn");
  expect(within(dialog).getByRole("option", { selected: true }).textContent).toContain(
    "Replay harness",
  );
  await user.clear(search);
  await user.type(search, "rply fxtrs");
  const results = within(dialog).getAllByRole("option");
  expect(results).toHaveLength(1);
  expect(results[0]?.getAttribute("aria-selected")).toBe("true");
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(location.pathname).toBe("/t/replay-harness");
  expect(new URLSearchParams(location.search).has("demo")).toBe(true);
});

it("moves through the palette results and restores focus on Escape", async () => {
  const user = demo();
  const trigger = screen.getByRole("button", { name: "Search or jump to" });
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
  vi.spyOn(window, "matchMedia").mockReturnValue(
    Object.assign(new EventTarget(), {
      matches: true,
      media: "(max-width: 819px)",
      onchange: null,
      addListener() {},
      removeListener() {},
    }),
  );
  const user = demo();
  await user.click(screen.getByRole("button", { name: "Expand sidebar" }));
  await screen.findByRole("link", { name: /Replay harness/ });
  await user.click(screen.getByRole("button", { name: "Search or jump to" }));
  await user.type(screen.getByRole("combobox"), "replay harness");
  await user.keyboard("{Enter}");
  expect(location.pathname).toBe("/t/replay-harness");
  expect(screen.queryByRole("complementary", { name: "Projects and runs" })).toBeNull();
});

it("toggles and persists the theme from the sidebar and command palette", async () => {
  const user = demo();
  await user.click(screen.getByRole("button", { name: "Switch to light theme" }));
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(localStorage.getItem("chorus.theme")).toBe("light");
  await user.keyboard("{Meta>}k{/Meta}");
  const search = screen.getByRole("combobox");
  await user.type(search, "toggle theme");
  await user.keyboard("{Enter}");
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(localStorage.getItem("chorus.theme")).toBe("dark");
});

it("opens the new thread flow and displays the demo RPC validation error", async () => {
  const user = demo();
  await screen.findByRole("link", { name: /Replay harness/ });
  await user.keyboard("{Control>}n{/Control}");
  const dialog = screen.getByRole("dialog", { name: "New thread" });
  expect(within(dialog).getByLabelText("Model")).toHaveProperty("value", "opus-5.5");
  await user.click(within(dialog).getByRole("button", { name: "Create thread" }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe(
    "Demo mode cannot run RPC calls.",
  );
});

it("creates a thread with the chosen project and opens its route after the response", async () => {
  const { client, socket, frame } = rpcFixture();
  const { shell } = createDemoData();
  const example = shell.threads[0];
  if (!example) throw new Error("No demo thread");
  mount(client);
  act(() => {
    socket().open();
    const sub = frame("sub").id;
    socket().receive({ t: "snap", sub, seq: 1, data: shell });
    socket().receive({ t: "sync", sub, seq: 1 });
  });
  const user = userEvent.setup();
  await user.keyboard("{Control>}n{/Control}");
  const dialog = screen.getByRole("dialog", { name: "New thread" });
  await user.selectOptions(within(dialog).getByLabelText("Project"), "ledgerline");
  await user.selectOptions(within(dialog).getByLabelText("Provider"), "codex");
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

it("announces when the connection is reconnecting", () => {
  const { client, socket } = rpcFixture();
  mount(client);
  act(() => socket().open());
  act(() => socket().close(1006));
  expect(screen.getByText("Reconnecting to Chorus…")).toBeTruthy();
});

it("prompts the user to reopen Chorus after an unauthorized close", async () => {
  const { client, socket } = rpcFixture();
  mount(client);
  act(() => socket().close(4401));
  await waitFor(() =>
    expect(
      screen.getByText("Reopen Chorus from its launcher").closest("[role=status]"),
    ).toBeTruthy(),
  );
});

it("shows a not-found empty state for unknown paths and links back home", async () => {
  const user = demo("/unknown?demo");
  expect(screen.getByRole("heading", { name: "Page not found", level: 2 })).toBeTruthy();
  await user.click(screen.getByRole("link", { name: "Back to Chorus" }));
  expect(screen.getByRole("heading", { name: "Start a new thread" })).toBeTruthy();
});

it("renders the component sheet at the developer route", () => {
  demo("/dev/components?demo");
  expect(screen.getByRole("heading", { name: "Studio components" })).toBeTruthy();
  expect(screen.getAllByRole("meter")).toHaveLength(3);
  expect(screen.getByRole("button", { name: "Open dialog" })).toBeTruthy();
});
