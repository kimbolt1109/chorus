import { describe, expect, it } from "vitest";

import { parseStreamKey } from "./streamKey.js";

describe("parseStreamKey", () => {
  it("recognizes the shell stream", () => {
    expect(parseStreamKey("shell")).toEqual({ kind: "shell" });
  });

  it("recognizes the stream of the owner's settings", () => {
    expect(parseStreamKey("preferences")).toEqual({ kind: "preferences" });
  });

  it("extracts the thread id from a thread stream", () => {
    expect(parseStreamKey("thread:abc")).toEqual({ kind: "thread", id: "abc" });
  });

  it("extracts the run id from a team stream", () => {
    expect(parseStreamKey("team:run-9")).toEqual({ kind: "team", id: "run-9" });
  });

  it("keeps colons inside an id", () => {
    expect(parseStreamKey("thread:a:b")).toEqual({ kind: "thread", id: "a:b" });
  });
});
