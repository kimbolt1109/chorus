import { describe, expect, it, vi } from "vitest";

import { LeftByCheckError, LeftByChecks } from "./leftByChecks.js";

describe("LeftByChecks", () => {
  it("lets a folder be used in which no check left anything", async () => {
    const left = new LeftByChecks();
    left.note("/wt/other", () => Promise.reject(new Error("disk full")));

    await expect(left.settle("/wt/alpha")).resolves.toBeUndefined();
  });

  it("holds a folder back, naming it and the error, until its files are put back", async () => {
    const left = new LeftByChecks();
    const putBack = vi.fn().mockRejectedValueOnce(new Error("No space left on device."));
    left.note("/wt/alpha", putBack);

    const settling = left.settle("/wt/alpha");
    await expect(settling).rejects.toBeInstanceOf(LeftByCheckError);
    await expect(settling).rejects.toThrow(
      "What the check changed in /wt/alpha could not be put back (No space left on device)",
    );

    await left.settle("/wt/alpha");
    await left.settle("/wt/alpha");
    expect(putBack).toHaveBeenCalledTimes(2);
  });
});
