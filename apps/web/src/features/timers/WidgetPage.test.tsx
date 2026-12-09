import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HOUR, MINUTE, makeTimer, mountWithServer, TARGETS } from "./timers.fixtures";
import { WidgetPage } from "./WidgetPage";

const NEXT = makeTimer({ id: "n1", message: "continue" });
const LATER = makeTimer({
  id: "n2",
  message: "run the nightly checks",
  targets: ["chorus_terminal:a"],
  fireAt: new Date(Date.now() + 3 * HOUR).toISOString(),
});

function server(timers = [LATER, NEXT]) {
  return {
    "timers.list": () => ({ timers }),
    "timers.targets": () => ({ targets: TARGETS }),
    "timers.create": () => NEXT,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("WidgetPage", () => {
  it("is a small round button that names the next timer and what needs you", async () => {
    await mountWithServer(<WidgetPage />, server());
    const orb = screen.getByRole("button", { name: /^Uriel\./ });
    expect(orb.getAttribute("aria-label")).toMatch(/Next timer in \d+m\./);
    // The demo shell has three threads waiting and one plan to approve.
    expect(orb.getAttribute("aria-label")).toMatch(/4 things need you\./);
    expect(orb.querySelector(".orb__dot")).not.toBeNull();
    expect(orb.querySelector(".orb__ring")).not.toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("draws no ring and no dot when nothing is scheduled and nothing is waiting", async () => {
    await mountWithServer(<WidgetPage />, server([]));
    const orb = screen.getByRole("button", { name: /^Uriel\./ });
    expect(orb.getAttribute("aria-label")).toContain("Nothing scheduled.");
    expect(orb.querySelector(".orb__ring")).toBeNull();
  });

  it("opens into the compact panel and closes back to the orb", async () => {
    await mountWithServer(<WidgetPage />, server());
    await userEvent.click(screen.getByRole("button", { name: /^Uriel\./ }));

    const panel = screen.getByRole("region", { name: "Uriel panel" });
    expect(within(panel).getByText(/3 working · 4 need you/)).toBeTruthy();
    expect(within(panel).getByText("Quick timer")).toBeTruthy();
    expect(within(panel).getByText("Needs you")).toBeTruthy();
    expect(within(panel).getByText("A plan is ready")).toBeTruthy();
    // Only the first two timers are listed, soonest first.
    expect(within(panel).getAllByText(/^"/).length).toBeGreaterThanOrEqual(2);
    const close = within(panel).getByRole("button", { name: "Close the panel" });
    expect(document.activeElement).toBe(close);

    await userEvent.click(close);
    expect(screen.queryByRole("region", { name: "Uriel panel" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Uriel\./ }));
  });

  it("closes the panel on Escape", async () => {
    await mountWithServer(<WidgetPage />, server());
    await userEvent.click(screen.getByRole("button", { name: /^Uriel\./ }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Uriel panel" })).toBeNull();
  });

  it("links to the full app instead of navigating the small window", async () => {
    await mountWithServer(<WidgetPage />, server());
    await userEvent.click(screen.getByRole("button", { name: /^Uriel\./ }));
    const all = screen.getByRole("link", { name: "All timers" });
    expect(all.getAttribute("href")).toContain("/timers");
    expect(all.getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("link", { name: "Review plan" }).getAttribute("href")).toContain(
      "/team/routing-cutoffs",
    );
  });

  it("sets a quick timer after a delay to the chosen target", async () => {
    const view = await mountWithServer(<WidgetPage />, server());
    await userEvent.click(screen.getByRole("button", { name: /^Uriel\./ }));
    const panel = screen.getByRole("region", { name: "Uriel panel" });
    const set = within(panel).getByRole("button", { name: "Set" }) as HTMLButtonElement;
    expect(set.disabled).toBe(true);

    await userEvent.type(within(panel).getByLabelText("Message"), "pnpm test");
    await userEvent.selectOptions(within(panel).getByLabelText("Send to"), "orca_terminal:b");
    await userEvent.selectOptions(within(panel).getByLabelText("Send after"), String(15 * MINUTE));
    await userEvent.click(set);
    await view.settle();
    expect(view.requests("timers.create").map((request) => request.params)).toEqual([
      {
        message: "pnpm test",
        targets: ["orca_terminal:b"],
        trigger: { type: "in", delayMs: 15 * MINUTE },
      },
    ]);
  });

  it("clears every interval when it unmounts", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const view = await mountWithServer(<WidgetPage />, server());
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
