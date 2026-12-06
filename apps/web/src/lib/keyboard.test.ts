import { afterEach, expect, it, vi } from "vitest";

import { newThreadBinding, platformModifier } from "./keyboard";

afterEach(() => {
  vi.restoreAllMocks();
});

it.each([
  ["MacIntel", "Meta"],
  ["Win32", "Control"],
  ["Linux x86_64", "Control"],
] as const)("resolves the platform modifier on %s", (platform, modifier) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  expect(platformModifier()).toBe(modifier);
});

it("uses the standalone binding in Electron", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 Electron/37.1.0");
  expect(newThreadBinding()).toBe("Mod+N");
});

it.each([
  [true, "Mod+N"],
  [false, "Mod+Alt+N"],
] as const)("selects %s for display-mode standalone=%s", (matches, expected) => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 Chrome/135.0.0.0");
  vi.spyOn(window, "matchMedia").mockReturnValue(
    Object.assign(new EventTarget(), {
      matches,
      media: "(display-mode: standalone)",
      onchange: null,
      addListener() {},
      removeListener() {},
    }),
  );
  expect(newThreadBinding()).toBe(expected);
});
