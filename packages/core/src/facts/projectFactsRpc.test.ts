import { describe, expect, it } from "vitest";

import { RpcMethods } from "../protocol/rpc.js";

describe("project fact methods", () => {
  it("writes only with the revision of a change that was shown", () => {
    const { params } = RpcMethods["projectFacts.apply"];
    const change = { type: "add", text: "The dev port is 4173." };
    expect(params.safeParse({ projectId: "project-1", change }).success).toBe(false);
    expect(params.safeParse({ projectId: "project-1", change, revision: "" }).success).toBe(false);
    expect(params.safeParse({ projectId: "project-1", change, revision: "a1" }).success).toBe(true);
  });

  it("takes a line to add or the exact lines to remove, and nothing else", () => {
    const { params } = RpcMethods["projectFacts.propose"];
    const accepts = (change: unknown): boolean =>
      params.safeParse({ projectId: "project-1", change }).success;
    expect(accepts({ type: "remove", file: "CLAUDE.md", source: "- One.\n  More." })).toBe(true);
    expect(accepts({ type: "remove", file: "CLAUDE.md", source: "" })).toBe(false);
    expect(accepts({ type: "remove", source: "- One." })).toBe(false);
    expect(accepts({ type: "edit", source: "- One.", text: "Two." })).toBe(false);
  });
});
