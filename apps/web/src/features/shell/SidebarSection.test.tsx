import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { SidebarSection } from "./SidebarSection";

afterEach(cleanup);

it("renders a closed section with its count and calls onToggle when clicked", async () => {
  const onToggle = vi.fn();
  const user = userEvent.setup();
  render(
    <SidebarSection label="Settled" count={2} open={false} controlsId="settled" onToggle={onToggle}>
      <p>Hidden row</p>
    </SidebarSection>,
  );

  const toggle = screen.getByRole("button", { name: /Settled/ });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.getAttribute("aria-controls")).toBe("settled");
  expect(toggle.textContent).toContain("2");
  expect(screen.getByText("Hidden row").closest("[hidden]")).not.toBeNull();

  await user.click(toggle);
  expect(onToggle).toHaveBeenCalledTimes(1);
});

it("shows the rows when the section is open", () => {
  render(
    <SidebarSection label="Snoozed" count={1} open controlsId="snoozed" onToggle={() => undefined}>
      <p>Visible row</p>
    </SidebarSection>,
  );

  expect(screen.getByRole("button", { name: /Snoozed/ }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(screen.getByText("Visible row").closest("[hidden]")).toBeNull();
});
