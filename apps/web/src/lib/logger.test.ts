import { afterEach, expect, it, vi } from "vitest";

import { log } from "./logger";

afterEach(() => {
  vi.restoreAllMocks();
});

it.each(["debug", "info", "warn", "error"] as const)(
  "forwards %s logs with structured details to console",
  (level) => {
    const spy = vi.spyOn(console, level).mockImplementation(() => {});
    const details = { type: "res", count: 2 };
    log(level, "Sample log", details);
    expect(spy).toHaveBeenCalledWith("Sample log", details);
  },
);
