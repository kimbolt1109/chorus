import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { demo, resetApp } from "@/app/App.fixtures";

beforeAll(async () => {
  // The page is a lazy route chunk; transform it once up front so no test waits on that first load.
  await import("./LayersView");
});

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  resetApp();
});

async function openLayers() {
  const user = demo("/layers?demo");
  // The top bar names the page too, as it does for Usage and Timers. The page itself is a lazy
  // chunk, so its heading arrives after the top bar's.
  await waitFor(() =>
    expect(screen.getAllByRole("heading", { level: 1, name: "Layers" })).toHaveLength(2),
  );
  return user;
}

function rail() {
  return screen.getByRole("complementary", { name: "Projects and runs" });
}

describe("Layers page (demo)", () => {
  it("shows the four layers in order, each with its health and active count", async () => {
    await openLayers();
    const stack = await screen.findByRole("list", { name: "The four layers" });
    const cards = within(stack).getAllByRole("listitem");
    expect(cards.map((card) => within(card).getByRole("heading").textContent)).toEqual([
      "Chief of Staff",
      "Specialists",
      "Execution Runtime",
      "CLI / TUI Connectors",
    ]);
    expect(within(cards[0] as HTMLElement).getByText("Layer 1")).toBeTruthy();
    expect(within(cards[0] as HTMLElement).getByText("Healthy")).toBeTruthy();
    expect(within(cards[3] as HTMLElement).getByText("4 of 5 connectors ready")).toBeTruthy();
  });

  it("lists every connector with whether it is connected and which can review read-only", async () => {
    await openLayers();
    const connectors = await screen.findByRole("region", { name: /Connectors/ });
    expect(within(connectors).getByText("4 of 5 connected")).toBeTruthy();
    const items = within(connectors).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    const qwen = items.find((item) => within(item).queryByText("Qwen Code") !== null);
    expect(within(qwen as HTMLElement).getByText("Not connected")).toBeTruthy();
    expect(within(qwen as HTMLElement).queryByText("Read-only")).toBeNull();
    const claude = items.find((item) => within(item).queryByText("Claude") !== null);
    expect(within(claude as HTMLElement).getByText("Connected")).toBeTruthy();
    expect(within(claude as HTMLElement).getByText("Read-only")).toBeTruthy();
  });

  it("shows a live handoff with who it is from and to, the model, the objective and the boundary", async () => {
    await openLayers();
    const active = await screen.findByRole("region", { name: /Active handoffs/ });
    expect(within(active).getByText("2 running")).toBeTruthy();
    const [coder] = within(active).getAllByRole("listitem");
    expect(within(coder as HTMLElement).getByText("Chief")).toBeTruthy();
    expect(within(coder as HTMLElement).getByText("Coder")).toBeTruthy();
    expect(within(coder as HTMLElement).getByText("opus-5.5 on Claude")).toBeTruthy();
    expect(
      within(coder as HTMLElement).getByText(/Add the drain guard to the websocket pump/),
    ).toBeTruthy();
    expect(within(coder as HTMLElement).getByText("Isolated worktree")).toBeTruthy();
    expect(within(coder as HTMLElement).getByText("2 checks")).toBeTruthy();
    // Started 4 minutes before the demo socket was built; the page clock may read a moment earlier.
    expect(within(coder as HTMLElement).getByText(/^[34]m ago$/)).toBeTruthy();
  });

  it("marks a recent handoff clean, and lists the paths a violating one touched with the reason", async () => {
    await openLayers();
    const recent = await screen.findByRole("region", { name: /Recent handoffs/ });
    expect(within(recent).getByText("2 handoffs with a warning")).toBeTruthy();

    const items = within(recent).getAllByRole("listitem", {});
    const flagged = items.find((item) =>
      within(item).queryByText("Touched 2 paths outside it"),
    ) as HTMLElement;
    expect(within(flagged).getByRole("img", { name: "Boundary warning" })).toBeTruthy();
    const paths = within(flagged).getByRole("list", { name: "Paths outside the boundary" });
    expect(within(paths).getByText("apps/server/src/api/rpcRouter.ts")).toBeTruthy();
    expect(within(paths).getByText("Outside its scope")).toBeTruthy();
    expect(within(paths).getByText(".git/hooks/pre-commit")).toBeTruthy();
    expect(within(paths).getByText("Forbidden path")).toBeTruthy();

    const clean = items.find((item) =>
      within(item).queryByText("Stayed inside its boundary"),
    ) as HTMLElement;
    expect(within(clean).getByRole("img", { name: "Clean" })).toBeTruthy();
  });

  it("shows five recent handoffs and the rest after Show all", async () => {
    const user = await openLayers();
    const recent = await screen.findByRole("region", { name: /Recent handoffs/ });
    const countRows = () =>
      within(recent).getAllByText(/^(Stayed inside|Touched \d+ paths? outside)/).length;
    expect(countRows()).toBe(5);
    await user.click(within(recent).getByRole("button", { name: "Show all 6" }));
    expect(countRows()).toBe(6);
    await user.click(within(recent).getByRole("button", { name: "Show fewer" }));
    expect(countRows()).toBe(5);
  });

  it("shows the top five models of the scorecard", async () => {
    await openLayers();
    const board = await screen.findByRole("table", { name: "Top models by score" });
    const rows = within(board).getAllByRole("row");
    // One header row, then at most five models.
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThanOrEqual(6);
    expect(within(board).getByText("opus-5.5")).toBeTruthy();
    expect(within(board).getByText("91.2")).toBeTruthy();
  });

  it("suggests a team from the demo tools: Claude leads, Codex reviews, OpenCode takes easy work", async () => {
    await openLayers();
    const card = await screen.findByRole("region", { name: /^Suggest a team/ });
    // The scorecard arrives after the first paint; the notes name the scores once it has.
    await within(card).findByText(/scores 91 on past tasks/);
    const table = within(card).getByRole("table", { name: "Suggested seats" });
    const [, lead, ...others] = within(table).getAllByRole("row") as HTMLElement[];
    expect(within(lead as HTMLElement).getByText("opus-5.5")).toBeTruthy();
    expect(within(lead as HTMLElement).getByText("Lead")).toBeTruthy();
    const reviewer = others.find((row) => within(row).queryByText("Reviewer") !== null);
    expect(within(reviewer as HTMLElement).getByText("gpt-6.2-sol")).toBeTruthy();
    expect(within(reviewer as HTMLElement).getByText(/^Codex/)).toBeTruthy();
    expect(within(table).getByText("muse-ember-1.1-free")).toBeTruthy();
    expect(within(card).getByText("Ready for a team run, a council and fugu.")).toBeTruthy();
    expect(
      within(card).getByRole("button", { name: "Start a team run with this team" }),
    ).toBeTruthy();
  });

  it("starts a team run with the suggested team: the New team run window opens with it", async () => {
    const user = await openLayers();
    const card = await screen.findByRole("region", { name: /^Suggest a team/ });
    await within(card).findByText(/scores 91 on past tasks/);

    await user.click(within(card).getByRole("button", { name: "Start a team run with this team" }));

    const dialog = await screen.findByRole("dialog", { name: "New team run" });
    expect(within(dialog).getByRole("button", { name: /^Lead opus-5\.5/ })).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: /^Builder \d muse-ember-1\.1-free/ }),
    ).toBeTruthy();
  });

  it("shows each handoff as the Chief's message with the specialist's reply under a finished one", async () => {
    await openLayers();
    const active = await screen.findByRole("region", { name: /Active handoffs/ });
    const [coder] = within(active).getAllByRole("listitem") as HTMLElement[];
    // A running handoff has the Chief's message and no reply yet.
    expect(within(coder as HTMLElement).queryByRole("img", { name: "Clean" })).toBeNull();

    const recent = await screen.findByRole("region", { name: /Recent handoffs/ });
    const thread = within(recent)
      .getAllByRole("listitem")
      .find((item) => within(item).queryByText(/Normalize import currency codes/) !== null);
    expect(within(thread as HTMLElement).getByText("Chief")).toBeTruthy();
    expect(within(thread as HTMLElement).getByText("Coder")).toBeTruthy();
    expect(
      within(thread as HTMLElement).getByText("gemini-4-neon-high on Antigravity"),
    ).toBeTruthy();
    expect(within(thread as HTMLElement).getByText("Touched 2 paths outside it")).toBeTruthy();
  });

  it("turns GrokBot off from the switch: the page explains it and the rail entry goes", async () => {
    const user = await openLayers();
    await screen.findByRole("list", { name: "The four layers" });
    expect(within(rail()).getByRole("link", { name: "Layers" }).getAttribute("href")).toContain(
      "/layers",
    );

    await user.click(screen.getByRole("switch", { name: "GrokBot" }));

    expect(await screen.findByRole("heading", { name: "GrokBot is off" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "The four layers" })).toBeNull();
    expect(screen.queryByRole("region", { name: /Active handoffs/ })).toBeNull();
    expect(screen.getByRole("switch", { name: "GrokBot" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    await waitFor(() => expect(within(rail()).queryByRole("link", { name: "Layers" })).toBeNull());
  });

  it("turns GrokBot back on from the empty state and reads the layers again", async () => {
    const user = await openLayers();
    await screen.findByRole("list", { name: "The four layers" });
    await user.click(screen.getByRole("switch", { name: "GrokBot" }));
    await screen.findByRole("heading", { name: "GrokBot is off" });

    await user.click(screen.getByRole("button", { name: "Turn on" }));

    expect(await screen.findByRole("list", { name: "The four layers" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "GrokBot is off" })).toBeNull();
    expect(screen.getByRole("switch", { name: "GrokBot" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(await within(rail()).findByRole("link", { name: "Layers" })).toBeTruthy();
  });

  it("marks Layers as the current page in the rail and titles the tab", async () => {
    await openLayers();
    await waitFor(() =>
      expect(
        within(rail()).getByRole("link", { name: "Layers" }).getAttribute("aria-current"),
      ).toBe("page"),
    );
    expect(document.title).toContain("Layers — Uriel");
  });
});
