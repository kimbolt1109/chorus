import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { probeStatus, REPLAY_MODELS, speedFactorOf } from "./replayCatalog.js";

describe("speedFactorOf", () => {
  it("runs replay-fast at normal speed and replay-slow four times slower", () => {
    expect(speedFactorOf("replay-fast")).toBe(1);
    expect(speedFactorOf("replay-slow")).toBe(4);
  });

  it("refuses a model the replay provider does not offer", () => {
    expect(() => speedFactorOf("constructor")).toThrow(ValidationError);
    expect(() => speedFactorOf("gpt-6")).toThrow(ValidationError);
  });
});

describe("probeStatus", () => {
  it("reports the replay version, both models and a signed-in account", () => {
    const status = probeStatus("replay-test", "2026-12-06T12:00:00.000Z");
    expect(status).toMatchObject({
      profileId: "replay-test",
      installed: true,
      version: "replay-1",
      signedIn: "yes",
      models: REPLAY_MODELS,
    });
  });
});
