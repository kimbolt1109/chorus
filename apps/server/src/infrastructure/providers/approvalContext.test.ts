import { resolve } from "node:path";
import { runsOutside } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { approvalContext } from "./approvalContext.js";

const SESSION = resolve("/work/ledger");

describe("approvalContext", () => {
  it("names the folder only when the command runs somewhere else", () => {
    const folder = (cwd: unknown) => approvalContext({ cwd, sessionCwd: SESSION }).cwd;
    expect(folder(resolve("/other"))).toBe(resolve("/other"));
    expect(folder("apps/../../other")).toBe(resolve("/work/other"));
    for (const own of [SESSION, `${SESSION}/`, ".", "", null, undefined, 7]) {
      expect(folder(own)).toBeUndefined();
    }
  });

  it("keeps every space of a folder, so that it is still known as part of the project", () => {
    for (const name of ["my  ledger", "my\u3000ledger", "my\u00a0ledger"]) {
      const root = resolve("/work", name);
      const says = approvalContext({ cwd: "apps", sessionCwd: root });
      expect(says.cwd).toBe(resolve(root, "apps"));
      expect(runsOutside(says, root)).toBe(false);
    }
  });

  it("keeps the reason to one short line of plain text", () => {
    expect(approvalContext({ reason: "Delete\n it\u001b[31m?" })).toEqual({
      reason: "Delete it [31m?",
    });
    expect(approvalContext({ reason: "x".repeat(5000) }).reason).toHaveLength(300);
    for (const none of ["", "  \n", null, undefined, {}]) {
      expect(approvalContext({ reason: none })).toEqual({});
    }
  });

  it("says that a command leaves the sandbox only when it does", () => {
    expect(approvalContext({ leavesSandbox: true })).toEqual({ leavesSandbox: true });
    expect(approvalContext({ leavesSandbox: false })).toEqual({});
  });
});
