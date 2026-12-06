import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { Tooltip } from "./Tooltip";

afterEach(cleanup);

it("associates a tooltip with its keyboard-focusable trigger", () => {
  render(
    <Tooltip content="View changes">
      <button>Diff</button>
    </Tooltip>,
  );
  const button = screen.getByRole("button", { name: "Diff" });
  const tooltip = document.getElementById(button.getAttribute("aria-describedby") ?? "");
  expect(tooltip?.getAttribute("role")).toBe("tooltip");
  expect(tooltip?.textContent).toBe("View changes");
});
