import { describe, expect, it } from "vitest";

import { parseRoute } from "@/features/routing/routes";

describe("council routes", () => {
  it("opens the list at /council", () => {
    expect(parseRoute("/council")).toEqual({ name: "council" });
    expect(parseRoute("/council/")).toEqual({ name: "council" });
  });

  it("opens a room at /council/<id>", () => {
    expect(parseRoute("/council/wal")).toEqual({ name: "councilRoom", councilId: "wal" });
    expect(parseRoute("/council/a%20b")).toEqual({ name: "councilRoom", councilId: "a b" });
  });

  it("does not open a room without an id or with more path", () => {
    expect(parseRoute("/council//")).toEqual({ name: "notFound" });
    expect(parseRoute("/council/wal/extra")).toEqual({ name: "notFound" });
  });
});
