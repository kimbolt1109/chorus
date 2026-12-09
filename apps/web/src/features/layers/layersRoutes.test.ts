import { describe, expect, it } from "vitest";

import { parseRoute } from "@/features/routing/routes";

describe("layers routes", () => {
  it("opens the page at /layers", () => {
    expect(parseRoute("/layers")).toEqual({ name: "layers" });
    expect(parseRoute("/layers/")).toEqual({ name: "layers" });
  });

  it("does not open a page below /layers", () => {
    expect(parseRoute("/layers/chief")).toEqual({ name: "notFound" });
  });
});
