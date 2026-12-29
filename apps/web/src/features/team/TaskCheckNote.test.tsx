import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TaskCheckNote } from "./TaskCheckNote";

afterEach(cleanup);

const failed = { command: "pnpm test", passed: false, tail: "1 failed", round: 1 };
const passed = { command: "pnpm test", passed: true, tail: "all passed", round: 2 };

describe("TaskCheckNote", () => {
  it("lists each round and offers the output of the round that failed", () => {
    render(<TaskCheckNote checks={[failed, passed]} />);
    const rounds = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(rounds).toEqual(["Round 1Failed", "Round 2Passed"]);
    expect(screen.getByText(/What failed in round 1/)).toBeTruthy();
  });

  it("offers no output when nothing failed, and shows nothing without a check", () => {
    const { container, rerender } = render(<TaskCheckNote checks={[passed]} />);
    expect(screen.queryByText(/What failed/)).toBeNull();
    rerender(<TaskCheckNote checks={[]} />);
    expect(container.textContent).toBe("");
  });
});
