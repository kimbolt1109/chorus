import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { demo, resetApp } from "@/app/App.fixtures";
import { parseRoute } from "@/features/routing/routes";

beforeAll(async () => {
  // The page is a lazy route chunk; transform it once up front so no test waits on that first load.
  await import("./PlaybookView");
});

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  resetApp();
});

const CALLERS = /When you change how a function fails/;

async function openPlaybook() {
  const user = demo("/playbook?demo");
  await screen.findByRole("region", { name: "Waiting for you" });
  return user;
}

const region = (name: string) => screen.getByRole("region", { name });

describe("Playbook page (demo)", () => {
  it("opens at /playbook and from the rail", async () => {
    expect(parseRoute("/playbook")).toEqual({ name: "playbook" });
    expect(parseRoute("/playbook/x")).toEqual({ name: "notFound" });
    await openPlaybook();
    const rail = screen.getByRole("complementary", { name: "Projects and runs" });
    expect(within(rail).getByRole("link", { name: "Playbook" })).toBeTruthy();
    expect(document.title).toContain("Playbook");
  });

  it("shows both sides of a trial and how far it is from a decision", async () => {
    await openPlaybook();
    const trial = region("On trial");
    const meters = within(trial).getAllByRole("meter");
    expect(meters.map((meter) => meter.getAttribute("aria-label"))).toEqual([
      "With the lesson: 5 of 6 tasks",
      "Without it: 2 of 5 tasks",
    ]);
    expect(within(trial).getByText("1 more task before the first decision")).toBeTruthy();
  });

  it("puts a waiting lesson on trial, and then retires it", async () => {
    const user = await openPlaybook();
    await user.click(screen.getByRole("button", { name: /^Try it: When you change/ }));
    await waitFor(() => expect(within(region("On trial")).getByText(CALLERS)).toBeTruthy());
    expect(screen.queryByRole("region", { name: "Waiting for you" })).toBeNull();
    expect(
      within(region("On trial")).getByText("12 more tasks before the first decision"),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /^Retire: When you change/ }));
    await waitFor(() => expect(screen.getByText("Retired (2)")).toBeTruthy());
  });

  it("writes a lesson that is used at once", async () => {
    const user = await openPlaybook();
    await user.click(screen.getByRole("button", { name: "Write a lesson" }));
    const dialog = screen.getByRole("dialog", { name: "Write a lesson" });
    const save = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Save lesson" });
    expect(save.disabled).toBe(true);
    await user.type(within(dialog).getByLabelText("Lesson"), "Read the ADRs first.");
    await user.selectOptions(within(dialog).getByLabelText("Where"), "harbor-site");
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const card = within(region("In use")).getByText("Read the ADRs first.").closest("li")!;
    expect(within(card).getByText("harbor-site · Builders")).toBeTruthy();

    await user.click(within(card).getByRole("button", { name: /^Put on trial/ }));
    await waitFor(() =>
      expect(within(region("On trial")).getByText("Read the ADRs first.")).toBeTruthy(),
    );
  });

  it("changes how Uriel learns and says what that means", async () => {
    const user = await openPlaybook();
    const modes = screen.getByRole("group", { name: "How Uriel learns" });
    expect(within(modes).getByRole("button", { pressed: true }).textContent).toBe("Suggest");
    await user.click(within(modes).getByRole("button", { name: "Automatic" }));
    await screen.findByText(/start their trial without asking/);
    await user.click(within(modes).getByRole("button", { name: "Off" }));
    await screen.findByText(/learns nothing new/);
    expect(screen.queryByRole("button", { name: "Learn from the last run" })).toBeNull();
  });
});
