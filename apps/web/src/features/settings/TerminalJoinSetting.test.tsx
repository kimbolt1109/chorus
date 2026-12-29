import { DEFAULT_PREFERENCES } from "@chorus/core";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TerminalJoinSetting } from "./TerminalJoinSetting";

afterEach(() => cleanup());

describe("TerminalJoinSetting", () => {
  it("is off at first, says what it opens, and saves the one key", async () => {
    const onSave = vi.fn(() => Promise.resolve(true));
    render(<TerminalJoinSetting preferences={DEFAULT_PREFERENCES} busy={false} onSave={onSave} />);
    const control = screen.getByRole("switch", { name: /Let a terminal on this computer join/ });
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(
      screen.getByText(
        "Any program that runs as you, agents included, could then read the key and act as you in Uriel.",
      ),
    ).toBeDefined();
    await userEvent.setup().click(control);
    expect(onSave).toHaveBeenCalledWith({ terminalJoin: true }, expect.any(String));
  });
});
