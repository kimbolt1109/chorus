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
  it("mints a fresh id when nothing is resumed", () => {
    expect(resolveNativeSession(undefined, counter())).toBe("native-1");
  });

  it("keeps the id of a session it resumes without minting a new one", () => {
    const next = counter();
    expect(resolveNativeSession({ nativeSessionId: "native-7", fork: false }, next)).toBe(
      "native-7",
    );
    expect(next()).toBe("native-1");
  });

  it("forks a resumed id into a freshly minted id", () => {
    expect(resolveNativeSession({ nativeSessionId: "native-7", fork: true }, counter())).toBe(
      "native-1",
    );
  });

  it("resumes an id this process never issued and keeps that id", () => {
    expect(resolveNativeSession({ nativeSessionId: "from-last-run", fork: false }, counter())).toBe(
      "from-last-run",
    );
  });
});
