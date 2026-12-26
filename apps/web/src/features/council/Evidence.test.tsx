import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { earlierRoundFixture } from "./council.fixtures";
import { Answers } from "./Evidence";

afterEach(cleanup);

describe("the answers of a decided council", () => {
  it("are those of the round the chair decided on, not of a later one", () => {
    render(<Answers council={earlierRoundFixture({ passed: true })} providers={[]} />);

    expect(screen.queryByText(/Second draft/)).toBeNull();
    expect(screen.getByText("Ranked first by 2")).toBeTruthy();
    expect(screen.getAllByText("Won verification")).toHaveLength(1);
  });
});
