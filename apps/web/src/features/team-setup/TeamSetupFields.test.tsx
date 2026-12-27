import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_TEAM_RULES, type TeamRules } from "./teamSetup";
import { TeamSetupFields } from "./TeamSetupFields";

afterEach(cleanup);

describe("how much of each tool a team may use", () => {
  const isReserveOn = () =>
    screen.getByRole("switch", { name: /^Leave some usage/ }).getAttribute("aria-checked");

  function open(rules: Partial<TeamRules> = {}): () => TeamRules {
    let latest = { ...DEFAULT_TEAM_RULES, ...rules };
    function Fields() {
      const [setup, setSetup] = useState({
        lead: null,
        builders: [],
        reviewers: [],
        rules: latest,
      });
      return (
        <TeamSetupFields
          setup={setup}
          providers={[]}
          onChange={(next) => {
            latest = next.rules;
            setSetup({ lead: null, builders: [], reviewers: [], rules: next.rules });
          }}
        />
      );
    }
    render(<Fields />);
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    return () => latest;
  }

  it("leaves some for the owner by itself, and asks for no number then", () => {
    open();
    expect(isReserveOn()).toBe("true");
    expect(screen.queryByLabelText("Usage cutoff")).toBeNull();
  });

  it("uses exactly the number that is set once that is off", () => {
    const rules = open();
    fireEvent.click(screen.getByRole("switch", { name: /^Leave some usage/ }));
    fireEvent.change(screen.getByLabelText("Usage cutoff"), { target: { value: "70" } });
    expect(rules()).toMatchObject({ usageCutoffPercent: 70 });
    expect(rules().usageReserve).toBeUndefined();
  });

  it("shows the number of a team that has one", () => {
    open({ usageCutoffPercent: 85, usageReserve: undefined });
    expect(isReserveOn()).toBe("false");
    expect(screen.getByLabelText<HTMLInputElement>("Usage cutoff").value).toBe("85");
  });
});
