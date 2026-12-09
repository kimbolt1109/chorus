import { describe, expect, it } from "vitest";

import { parseRoute } from "@/features/routing/routes";

describe("the timers routes", () => {
  it("opens the timers page at /timers", () => {
    expect(parseRoute("/timers")).toEqual({ name: "timers" });
    expect(parseRoute("/timers/")).toEqual({ name: "timers" });
  });

  it("opens the orb page at /widget", () => {
    expect(parseRoute("/widget")).toEqual({ name: "widget" });
  });

  it("does not take deeper paths", () => {
    expect(parseRoute("/timers/extra")).toEqual({ name: "notFound" });
    expect(parseRoute("/widget/extra")).toEqual({ name: "notFound" });
  });
});
