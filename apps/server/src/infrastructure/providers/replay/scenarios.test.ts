import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { parseScenarios } from "./scenarios.js";

const VALID = {
  id: "greet",
  title: "Greeting",
  match: "^hello",
  steps: [
    { type: "text", text: "hi" },
    { type: "command", command: "pnpm test", output: "ok\n", exitCode: 0 },
    { type: "delay", ms: 10 },
  ],
};

describe("parseScenarios", () => {
  it("returns well-formed scenarios unchanged", () => {
    expect(parseScenarios([VALID])).toEqual([VALID]);
  });

  it("rejects a match pattern that is not a regular expression", () => {
    expect(() => parseScenarios([{ ...VALID, match: "(unclosed" }])).toThrow(ValidationError);
  });

  it("rejects an unknown step type", () => {
    const bad = { ...VALID, steps: [{ type: "teleport" }] };
    expect(() => parseScenarios([bad])).toThrow(ValidationError);
  });

  it("rejects two scenarios that share an id", () => {
    expect(() => parseScenarios([VALID, { ...VALID, title: "Copy" }])).toThrow(
      /duplicate replay scenario id "greet"/,
    );
  });

  it("rejects a usage_limit step whose resetsAt is not an ISO timestamp", () => {
    const bad = { ...VALID, steps: [{ type: "usage_limit", resetsAt: "tomorrow" }] };
    expect(() => parseScenarios([bad])).toThrow(ValidationError);
  });

  it("names the step and explains why when a command still carries needsApproval", () => {
    const legacy = {
      ...VALID,
      steps: [
        { type: "command", command: "pnpm test", output: "", exitCode: 0, needsApproval: true },
      ],
    };
    expect(() => parseScenarios([legacy])).toThrow(
      "invalid replay scenarios: 0.steps.0: needsApproval is no longer supported: approval follows the session's permission mode",
    );
  });

  it("rejects any other unknown key on a file_change step", () => {
    const bad = {
      ...VALID,
      steps: [{ type: "file_change", path: "a.txt", content: "a\n", mode: "0644" }],
    };
    expect(() => parseScenarios([bad])).toThrow(/Unrecognized key/);
  });
});
