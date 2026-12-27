import { describe, expect, it } from "vitest";

import { expandVariables, mergeEnv, sendsLoopbackToProxy, settingsEnv } from "./claudeServerEnv.js";

describe("expandVariables", () => {
  const env = { TOKEN: "t", EMPTY: "" };
  it.each([
    ["Bearer ${TOKEN}", "Bearer t"],
    ["${MISSING:-a:-b}", "a:-b"],
    ["${TOKEN:-other}", "t"],
    ["${MISSING}", "${MISSING}"],
    ["$TOKEN %TOKEN%", "$TOKEN %TOKEN%"],
  ])("reads %s as Claude Code does", (text, expected) => {
    expect(expandVariables(text, env, "linux")).toBe(expected);
  });

  it("knows a variable by any case on Windows only", () => {
    expect(expandVariables("${token}", env, "win32")).toBe("t");
    expect(expandVariables("${token}", env, "linux")).toBe("${token}");
  });
});

describe("mergeEnv", () => {
  it("lets the later value win, on Windows also under another spelling", () => {
    const layers = [{ Path: "a", KEEP: "1" }, { PATH: "b" }] as const;
    expect(mergeEnv("win32", ...layers)).toEqual({ PATH: "b", KEEP: "1" });
    expect(mergeEnv("linux", ...layers)).toEqual({ Path: "a", PATH: "b", KEEP: "1" });
  });
});

describe("settingsEnv", () => {
  it("reads the plain values", () => {
    expect(settingsEnv({ env: { A: "a", B: 2, C: true, D: { no: 1 } } })).toEqual({
      A: "a",
      B: "2",
      C: "true",
    });
    expect(settingsEnv({ env: "no" })).toEqual({});
  });
});

describe("sendsLoopbackToProxy", () => {
  it("is so for a proxy without an exception for this computer", () => {
    const proxy = { http_proxy: "http://proxy:8080" };
    expect(sendsLoopbackToProxy(proxy, "linux")).toBe(true);
    expect(sendsLoopbackToProxy({ ...proxy, NO_PROXY: "localhost,127.0.0.1" }, "linux")).toBe(
      false,
    );
    expect(sendsLoopbackToProxy({ HTTPS_PROXY: "http://proxy:8080" }, "linux")).toBe(false);
    expect(sendsLoopbackToProxy({}, "linux")).toBe(false);
  });
});
