import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { councilFixture, mountCouncil, useQuietTimers } from "./council.fixtures";
import { CouncilList } from "./CouncilList";

// These tests drive a whole room against a scripted socket; a busy machine must not time them out.
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  history.replaceState(null, "", "/");
});

describe("Council list", () => {
  it("lists the councils with their state, newest first, each linking to its room", async () => {
    const room = await mountCouncil(<CouncilList />);
    await room.respond("councils.list", {
      councils: [councilFixture("wal"), councilFixture("wal-live")],
    });
    const rows = within(screen.getByRole("region", { name: "Councils" })).getAllByRole("link");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute("href")).toBe("/council/wal-live");
    expect(rows[0]?.textContent).toContain("Should the event store move to WAL mode?");
    expect(rows[0]?.textContent).toContain("Fugu · 3 voices");
    expect(rows[0]?.textContent).toContain("Verifying");
    expect(rows[1]?.getAttribute("href")).toBe("/council/wal");
    expect(rows[1]?.textContent).toContain("Decided");
  });

  it("invites the first council when there are none", async () => {
    const user = userEvent.setup();
    const room = await mountCouncil(<CouncilList />);
    await room.respond("councils.list", { councils: [] });
    expect(screen.getByText("No councils yet")).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "New council" })[1] as HTMLElement);
    expect(screen.getByRole("dialog", { name: "New council" })).toBeTruthy();
  });

  it("reads the list again while a council works and stops once all have settled", async () => {
    useQuietTimers();
    const room = await mountCouncil(<CouncilList />);
    await room.respond("councils.list", { councils: [councilFixture("wal-live")] });
    expect(room.requests("councils.list")).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(room.requests("councils.list")).toHaveLength(2);
    await room.respond("councils.list", { councils: [councilFixture("wal")] });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(room.requests("councils.list")).toHaveLength(2);
  });

  it("stops reading the list when the page goes away", async () => {
    useQuietTimers();
    const room = await mountCouncil(<CouncilList />);
    await room.respond("councils.list", { councils: [councilFixture("wal-live")] });
    cleanup();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(room.requests("councils.list")).toHaveLength(1);
  });

  it("shows older councils on request and keeps them when the list is read again", async () => {
    useQuietTimers();
    const room = await mountCouncil(<CouncilList />);
    const live = { ...councilFixture("wal-live"), createdAt: "2026-12-12T09:00:00Z" };
    const old = { ...councilFixture("wal"), id: "old", createdAt: "2026-12-01T09:00:00Z" };
    const links = () =>
      within(screen.getByRole("region", { name: "Councils" }))
        .getAllByRole("link")
        .map((link) => link.getAttribute("href"));
    const lastCall = () => room.requests("councils.list").at(-1)?.params;

    expect(lastCall()).toEqual({ limit: 50 });
    await room.respond("councils.list", { councils: [live], nextCursor: "wal-live" });
    expect(links()).toEqual(["/council/wal-live"]);

    await act(async () => {
      screen.getByRole("button", { name: "Show older councils" }).click();
      await vi.advanceTimersByTimeAsync(0);
    });
    await room.respond("councils.list", { councils: [live], nextCursor: "wal-live" });
    expect(lastCall()).toEqual({ limit: 50, cursor: "wal-live" });
    expect(links()).toEqual(["/council/wal-live"]);
    await room.respond("councils.list", { councils: [old], nextCursor: null });
    expect(links()).toEqual(["/council/wal-live", "/council/old"]);
    expect(screen.queryByRole("button", { name: "Show older councils" })).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await room.respond("councils.list", { councils: [live], nextCursor: "wal-live" });
    await room.respond("councils.list", { councils: [old], nextCursor: null });
    expect(links()).toEqual(["/council/wal-live", "/council/old"]);
  });

  it("opens the sheet from the header and from ?sheet=new", async () => {
    const user = userEvent.setup();
    const room = await mountCouncil(<CouncilList />);
    await room.respond("councils.list", { councils: [councilFixture("wal")] });
    await user.click(screen.getByRole("button", { name: "New council" }));
    expect(screen.getByRole("dialog", { name: "New council" })).toBeTruthy();
    cleanup();

    history.replaceState(null, "", "/council?sheet=new");
    await mountCouncil(<CouncilList />);
    await waitFor(() => expect(screen.getByRole("dialog", { name: "New council" })).toBeTruthy());
  });
});
