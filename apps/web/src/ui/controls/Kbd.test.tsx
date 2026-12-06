import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { Kbd } from "./Kbd";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([
  ["Win32", "Ctrl"],
  ["MacIntel", "Cmd"],
])("labels the modifier for %s", (platform, label) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  render(<Kbd keys="Mod+K" />);
  expect(screen.getByText(label).tagName).toBe("KBD");
});
