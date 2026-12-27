import { describe, expect, it } from "vitest";

import { DEFAULT_PREFERENCES, PreferencesPatchSchema, PreferencesSchema } from "../preferences.js";
import { RpcMethods } from "../protocol/rpc.js";

describe("the MCP server settings", () => {
  it("start servers when they are used, unless the owner says otherwise", () => {
    const { startMcpWhenUsed, mcpServerModes, ...saved } = DEFAULT_PREFERENCES;

    expect(startMcpWhenUsed).toBe(true);
    expect(mcpServerModes).toEqual({});
    expect(PreferencesSchema.parse(saved)).toEqual(DEFAULT_PREFERENCES);
  });

  it("are patched one at a time", () => {
    expect(PreferencesPatchSchema.parse({ startMcpWhenUsed: false })).toEqual({
      startMcpWhenUsed: false,
    });
    const modes = { "user:github": "shared", "user:browser": "direct" };
    expect(PreferencesPatchSchema.parse({ mcpServerModes: modes })).toEqual({
      mcpServerModes: modes,
    });
    expect(
      PreferencesPatchSchema.safeParse({ mcpServerModes: { "user:github": "always" } }).success,
    ).toBe(false);
  });

  it("have a list whose entries say why a server cannot be changed", () => {
    const server = {
      id: "user:files",
      name: "files",
      scope: "user",
      project: null,
      mode: "direct",
      canShare: true,
      directReason: "It asks Claude Code for the project folder.",
    };
    expect(RpcMethods["mcpServers.list"].result.parse({ servers: [server] })).toEqual({
      servers: [server],
    });
  });
});
