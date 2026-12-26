import { FailureSchema } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { lostSessionFailure } from "./lostSession.js";

describe("the failure of a session the CLI no longer has", () => {
  it("keeps the CLI's words and the code a thread starts over on", () => {
    expect(FailureSchema.parse(lostSessionFailure("session not found: s1"))).toEqual({
      class: "validation_error",
      code: "resume_target_not_found",
      message: "session not found: s1",
      retryable: false,
    });
  });
});
