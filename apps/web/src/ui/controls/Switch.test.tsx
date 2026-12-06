import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Switch } from "./Switch";

afterEach(cleanup);

describe("Switch", () => {
  it("renders with role=switch and toggles aria-checked on click", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(
      <Switch
        id="lean"
        checked={false}
        label="Lean profile"
        description="Run without user hooks."
        onChange={onChange}
      />,
    );
    const control = screen.getByRole("switch", { name: /Lean profile/i });
    expect(control.getAttribute("aria-checked")).toBe("false");
    await user.click(control);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("does not fire when disabled", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Switch id="lean2" checked disabled label="Disabled toggle" onChange={onChange} />);
    await user.click(screen.getByRole("switch", { name: /Disabled toggle/i }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
