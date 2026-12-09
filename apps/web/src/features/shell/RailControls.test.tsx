import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { RailButton, RailLink } from "./RailControls";

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("names an icon button, announces its shortcut and keeps the shortcut chip in a tip", () => {
  render(<RailButton icon="menu" label="Collapse sidebar" shortcut="Mod+B" />);

  const button = screen.getByRole("button", { name: "Collapse sidebar" });
  expect(button.getAttribute("aria-keyshortcuts")).toBe("Control+B");
  const tip = button.querySelector(".rail-tip");
  expect(tip?.getAttribute("aria-hidden")).toBe("true");
  expect([...button.querySelectorAll("kbd")].map((key) => key.textContent)).toEqual(["Ctrl", "B"]);
});

it("draws no chip and no aria-keyshortcuts for a command with no binding", () => {
  render(<RailButton icon="plus" label="New thread" shortcut={null} small />);

  const button = screen.getByRole("button", { name: "New thread" });
  expect(button.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(button.querySelector("kbd")).toBeNull();
  expect(button.className).toContain("rail-btn--sm");
});

it("is a link with a current page and the open count in its name", () => {
  render(<RailLink href="/workflows" icon="flow" label="Workflows" current count={2} />);

  const link = screen.getByRole("link", { name: "Workflows, 2 open" });
  expect(link.getAttribute("aria-current")).toBe("page");
  expect(link.getAttribute("href")).toBe("/workflows");
});

it("shows no count when nothing is open", () => {
  render(<RailLink href="/workflows" icon="flow" label="Workflows" count={0} />);

  expect(
    screen.getByRole("link", { name: "Workflows" }).querySelector(".rail-btn__count"),
  ).toBeNull();
});
