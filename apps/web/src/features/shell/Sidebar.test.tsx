import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { demo, resetApp } from "@/app/App.fixtures";

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  resetApp();
});

it("opens with Today and what needs the owner, then each project with its threads and team runs", async () => {
  demo();
  const rail = screen.getByRole("complementary", { name: "Projects and runs" });
  const today = within(rail).getByRole("link", { name: /^Today/ });
  expect(today.getAttribute("aria-current")).toBe("page");
  expect((await within(today).findByLabelText("4 need you")).textContent).toBe("4");

  const nav = within(rail).getByRole("navigation", { name: "Threads and team runs" });
  expect(await within(nav).findByRole("link", { name: /Resume and backpressure/ })).toBeTruthy();
  expect(
    within(nav).getByRole("link", { name: /Usage cutoffs in the routing table/ }),
  ).toBeTruthy();
  const project = within(nav).getByRole("button", { name: "chorus" });
  expect(project.getAttribute("aria-expanded")).toBe("true");
});

it("puts the new-thread plus on the first project's label and the creation entries at the end", async () => {
  demo();
  const rail = screen.getByRole("complementary", { name: "Projects and runs" });

  expect(await within(rail).findAllByRole("button", { name: "New thread" })).toHaveLength(1);
  const labels = ["Add project", "New scratch thread", "New team run"];
  for (const name of labels) expect(within(rail).getByRole("button", { name })).toBeTruthy();
});

it("lists the subscription limits, Workflows, Councils, Timers, Usage and Settings below the threads", async () => {
  demo();
  const rail = screen.getByRole("complementary", { name: "Projects and runs" });

  expect(await within(rail).findAllByRole("meter")).toHaveLength(3);
  expect(within(rail).getByRole("link", { name: "Councils" }).getAttribute("href")).toContain(
    "/council",
  );
  expect(within(rail).getByRole("link", { name: "Workflows" }).getAttribute("href")).toContain(
    "/workflows",
  );
  expect(within(rail).getByRole("link", { name: "Timers" }).getAttribute("href")).toContain(
    "/timers",
  );
  expect(within(rail).getByRole("link", { name: "Usage" }).getAttribute("href")).toContain(
    "/usage",
  );
  expect(within(rail).getByRole("link", { name: "Settings" }).getAttribute("href")).toContain(
    "/settings",
  );
});

it("shows a thread that waits as a dot with its label, and one that runs as the speaking mark", async () => {
  demo();
  const rail = screen.getByRole("complementary", { name: "Projects and runs" });

  const waiting = await within(rail).findByRole("link", { name: /Replay harness.*Needs approval/ });
  expect(waiting.querySelector(".rail-dot")).not.toBeNull();
  const running = within(rail).getByRole("link", { name: /Backpressure on the thread.*Running/ });
  expect(running.querySelector('[data-sprite="uriel"][data-state="speaking"]')).not.toBeNull();
});
