import { ProviderError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { resolveNativeSession } from "./replaySessionIds.js";

function counter(): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `native-${next}`;
  };
}

describe("resolveNativeSession", () => {
  it("mints and remembers a fresh id when nothing is resumed", () => {
    const known = new Set<string>();
    expect(resolveNativeSession(undefined, known, counter())).toBe("native-1");
    expect(known.has("native-1")).toBe(true);
  });

  it("resumes a remembered id without minting a new one", () => {
    const known = new Set(["native-1"]);
    const next = counter();
    expect(resolveNativeSession({ nativeSessionId: "native-1", fork: false }, known, next)).toBe(
      "native-1",
    );
    expect(next()).toBe("native-1");
  });

  it("forks a remembered id into a new id that is also remembered", () => {
    const known = new Set(["native-1"]);
    const forked = resolveNativeSession(
      { nativeSessionId: "native-1", fork: true },
      known,
      () => "native-2",
    );
    expect(forked).toBe("native-2");
    expect([...known]).toEqual(["native-1", "native-2"]);
  });

  it("refuses to resume an id this process never issued", () => {
    expect(() =>
      resolveNativeSession({ nativeSessionId: "ghost", fork: false }, new Set(), counter()),
    ).toThrow(ProviderError);
  });
});
