import { describe, expect, it } from "vitest";

import { gateStep, type GateInput } from "./permissionGate.js";

function gate(overrides: Partial<GateInput>): string {
  return gateStep({
    mode: "auto",
    kind: "command",
    needsApproval: false,
    remembered: false,
    ...overrides,
  });
}

describe("gateStep", () => {
  it("declines every gated step in plan mode", () => {
    expect(gate({ mode: "plan", kind: "command" })).toBe("decline");
    expect(gate({ mode: "plan", kind: "file_change" })).toBe("decline");
  });

  it("asks for every command and file change in ask mode", () => {
    expect(gate({ mode: "ask", kind: "command" })).toBe("ask");
    expect(gate({ mode: "ask", kind: "file_change" })).toBe("ask");
  });

  it("asks only for commands in edits mode, and for file changes marked needsApproval", () => {
    expect(gate({ mode: "edits", kind: "command" })).toBe("ask");
    expect(gate({ mode: "edits", kind: "file_change" })).toBe("run");
    expect(gate({ mode: "edits", kind: "file_change", needsApproval: true })).toBe("ask");
  });

  it("never asks in auto or full mode, even when a step is marked needsApproval", () => {
    for (const mode of ["auto", "full"] as const) {
      expect(gate({ mode, kind: "command", needsApproval: true })).toBe("run");
      expect(gate({ mode, kind: "file_change", needsApproval: true })).toBe("run");
    }
  });

  it("runs a step without asking again once an allow_always covers it", () => {
    expect(gate({ mode: "ask", kind: "command", remembered: true })).toBe("run");
  });

  it("still declines in plan mode even when the step was remembered", () => {
    expect(gate({ mode: "plan", kind: "command", remembered: true })).toBe("decline");
  });
});
