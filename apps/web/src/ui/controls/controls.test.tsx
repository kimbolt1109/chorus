import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { Kbd } from "./Kbd";
import { Tabs } from "./Tabs";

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

it("moves focus with arrow keys and selects a tab with Enter", async () => {
  function TabDemo() {
    const [tab, select] = useState("diff");
    return (
      <Tabs
        label="Panel"
        value={tab}
        onChange={select}
        items={[
          { id: "diff", label: "Diff", panel: "File changes" },
          { id: "term", label: "Terminal", panel: null, disabled: true },
          { id: "files", label: "Files", panel: "Project files" },
        ]}
      />
    );
  }
  const user = userEvent.setup();
  render(<TabDemo />);
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Diff" }));
  await user.keyboard("{ArrowRight}");
  const files = screen.getByRole("tab", { name: "Files" });
  expect(document.activeElement).toBe(files);
  expect(files.getAttribute("aria-selected")).toBe("false");
  await user.keyboard("{Enter}");
  expect(files.getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tabpanel", { name: "Files" }).textContent).toBe("Project files");
});
