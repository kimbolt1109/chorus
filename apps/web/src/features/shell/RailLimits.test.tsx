import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { RailLimits } from "./RailLimits";

afterEach(cleanup);

it("draws one line per limit: name, percent and a thin bar that opens Usage", () => {
  const { shell } = createDemoData();
  render(<RailLimits providers={shell.providers} />);

  const block = screen.getByRole("link", { name: "Subscription limits" });
  expect(block.getAttribute("href")).toBe("/usage");
  expect(within(block).getByText("Claude · 5h window")).toBeTruthy();
  expect(within(block).getByText("62%")).toBeTruthy();
  const meters = within(block).getAllByRole("meter");
  expect(meters.map((meter) => meter.getAttribute("aria-valuenow"))).toEqual(["62", "31", "84"]);
  expect(meters.map((meter) => meter.getAttribute("aria-label"))).toEqual([
    "Claude 5h window",
    "Codex Weekly",
    "Antigravity Gemini pool",
  ]);
});

it("warns on a limit within ten points of the cutoff, and only then", () => {
  const { shell } = createDemoData();
  const { container, rerender } = render(<RailLimits providers={shell.providers} />);
  const near = () =>
    [...container.querySelectorAll(".rail-limit")].map((line) => line.hasAttribute("data-near"));
  expect(near()).toEqual([false, false, true]);

  rerender(<RailLimits providers={shell.providers} cutoffPercent={100} />);
  expect(near()).toEqual([false, false, false]);
  rerender(<RailLimits providers={shell.providers} cutoffPercent={50} />);
  expect(near()).toEqual([true, false, true]);
});

it("is left out when no provider reports a limit", () => {
  const { shell } = createDemoData();
  const silent = shell.providers.map((entry) => ({ ...entry, quota: null }));
  const { container } = render(<RailLimits providers={silent} />);
  expect(container.firstChild).toBeNull();
});
