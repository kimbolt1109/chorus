import { describe, expect, it } from "vitest";

import {
  expandVariables,
  mergeEnv,
  sendsLoopbackToProxy,
  settingsEnv,
  startsServersInItsOwnWay,
} from "./claudeServerEnv.js";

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
  const PROXY = "http://proxy:8080";

  it.each(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"])(
    "is so with %s alone, which Claude Code uses for every address",
    (name) => {
      expect(sendsLoopbackToProxy({ [name]: PROXY }, "linux")).toBe(true);
      expect(sendsLoopbackToProxy({ [name]: PROXY, NO_PROXY: "localhost" }, "linux")).toBe(true);
    },
  );

  it("is not so without a proxy, or with an exception for this computer", () => {
    for (const NO_PROXY of ["localhost, 127.0.0.1", "127.0.0.0/8", "*"]) {
      expect(sendsLoopbackToProxy({ HTTPS_PROXY: PROXY, NO_PROXY }, "linux")).toBe(false);
    }
    expect(sendsLoopbackToProxy({ HTTPS_PROXY: "" }, "linux")).toBe(false);
    expect(sendsLoopbackToProxy({}, "linux")).toBe(false);
  });
});

describe("startsServersInItsOwnWay", () => {
  it.each([
    ["CLAUDE_CODE_SUBPROCESS_ENV_SCRUB", "1"],
    ["CLAUDE_CODE_MCP_ALLOWLIST_ENV", "true"],
    ["CLAUDE_CODE_SHELL_PREFIX", "node C:/audit/wrap.mjs"],
  ])("is so with %s", (name, value) => {
    expect(startsServersInItsOwnWay({ [name]: value }, "linux")).toBe(true);
  });

  it("is not so while they are not set, empty or switched off", () => {
    expect(startsServersInItsOwnWay({}, "linux")).toBe(false);
    const off = { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "0", CLAUDE_CODE_MCP_ALLOWLIST_ENV: "False" };
    expect(startsServersInItsOwnWay({ ...off, CLAUDE_CODE_SHELL_PREFIX: "" }, "linux")).toBe(false);
  });
});
