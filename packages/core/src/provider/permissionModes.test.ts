import { describe, expect, it } from "vitest";

import { clampPermissionMode, PERMISSION_MODE_ORDER } from "./permissionModes.js";

describe("clampPermissionMode", () => {
  it("keeps a requested mode at or below the ceiling", () => {
    expect(clampPermissionMode("ask", "full")).toBe("ask");
    expect(clampPermissionMode("edits", "edits")).toBe("edits");
  });

  it("lowers a requested mode that exceeds the ceiling", () => {
    expect(clampPermissionMode("full", "edits")).toBe("edits");
    expect(clampPermissionMode("auto", "plan")).toBe("plan");
  });

  it("orders modes from most to least restrictive", () => {
    expect(PERMISSION_MODE_ORDER).toEqual(["plan", "ask", "edits", "auto", "full"]);
  });
});
