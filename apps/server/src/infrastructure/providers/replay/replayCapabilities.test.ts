import { ProviderCapabilitiesSchema } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { replayCapabilities } from "./replayCapabilities.js";

describe("replayCapabilities", () => {
  it("satisfies the ProviderCapabilities schema", () => {
    expect(ProviderCapabilitiesSchema.safeParse(replayCapabilities()).success).toBe(true);
  });

  it("returns a fresh copy so callers cannot change the shared flags", () => {
    const first = replayCapabilities();
    first.permissionModes.pop();
    expect(replayCapabilities().permissionModes).toHaveLength(5);
  });
});
