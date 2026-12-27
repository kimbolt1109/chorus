import { describe, expect, it, vi } from "vitest";

import { ClaudePolicies } from "./claudePolicies.js";

const none = () => Promise.resolve(false);

describe("ClaudePolicies", () => {
  it("looks once for the computer's and the user's rules in the Windows registry", async () => {
    const askRegistry = vi.fn(async (_key: string): Promise<number | null> => 1);
    const policies = new ClaudePolicies("win32", askRegistry, none);

    expect(await policies.exist({})).toBe(false);
    expect(await policies.exist({})).toBe(false);

    expect(askRegistry.mock.calls.map(([key]) => key)).toEqual([
      "HKLM\\SOFTWARE\\Policies\\ClaudeCode",
      "HKCU\\SOFTWARE\\Policies\\ClaudeCode",
    ]);
  });

  it("finds rules under either key", async () => {
    for (const root of ["HKLM", "HKCU"]) {
      const askRegistry = (key: string) => Promise.resolve(key.startsWith(root) ? 0 : 1);
      expect(await new ClaudePolicies("win32", askRegistry, none).exist({}), root).toBe(true);
    }
  });

  it("takes rules for given while the registry cannot be read, and asks again", async () => {
    const askRegistry = vi.fn(async (_key: string): Promise<number | null> => 1);
    askRegistry.mockResolvedValueOnce(null);
    const policies = new ClaudePolicies("win32", askRegistry, none);

    expect(await policies.exist({})).toBe(true);
    expect(await policies.exist({})).toBe(false);
  });

  it("looks for the preferences an organisation sets on a Mac, and nowhere on Linux", async () => {
    const files = [
      "/Library/Managed Preferences/com.anthropic.claudecode.plist",
      "/Library/Managed Preferences/me/com.anthropic.claudecode.plist",
    ];
    const askRegistry = () => Promise.reject(new Error("there is no registry"));
    for (const file of files) {
      const isFile = (path: string) => Promise.resolve(path === file);
      const exist = (platform: NodeJS.Platform) =>
        new ClaudePolicies(platform, askRegistry, isFile).exist({ USER: "me" });
      expect(await exist("darwin"), file).toBe(true);
      expect(await exist("linux"), file).toBe(false);
    }
    expect(await new ClaudePolicies("darwin", askRegistry, none).exist({})).toBe(false);
  });
});
