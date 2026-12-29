import type { ModelRef } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { CouncilModelResolver } from "./councilPorts.js";
import { resolveCouncilSeats } from "./councilTurns.js";

const model = (profileId: string, name = "m"): ModelRef => ({ profileId, model: name });
const SIX = ["claude", "codex", "agy"].flatMap((id) => [model(id, "one"), model(id, "two")]);

/** Models the way the resolver lists them: one of each account in turn. */
const resolver: CouncilModelResolver = {
  getGroup: () => null,
  getDefaultGroup: () => null,
  listGroups: () => [],
  listAvailableModels: () => [...SIX].sort((a, b) => a.model.localeCompare(b.model)),
};

const voicesOf = (input: Partial<Parameters<typeof resolveCouncilSeats>[0]>) =>
  resolveCouncilSeats({ question: "Q?", ...input }, "council", resolver)
    .seats.filter((seat) => seat.role === "voice")
    .map((seat) => seat.model);

describe("the voices of a council", () => {
  it("are three on different accounts when nobody chose them", () => {
    expect(voicesOf({}).map((voice) => voice.profileId)).toEqual(["claude", "codex", "agy"]);
  });

  it("are all the ones that were named, up to eight", () => {
    const named = [...SIX, model("qwen"), model("opencode")];
    expect(voicesOf({ voices: named.map((ref) => ({ model: ref })) })).toEqual(named);
  });
});
