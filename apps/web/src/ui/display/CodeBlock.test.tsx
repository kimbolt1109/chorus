import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeBlock } from "./CodeBlock";
import { languageForPath, normalizeLanguage } from "./shikiHighlighter";

afterEach(cleanup);

describe("CodeBlock & shikiHighlighter", () => {
  it("normalizes common language aliases and file extensions", () => {
    expect(normalizeLanguage("ts")).toBe("typescript");
    expect(normalizeLanguage("ps1")).toBe("powershell");
    expect(normalizeLanguage("unknown-lang")).toBeNull();
    expect(languageForPath("apps/server/src/index.ts")).toBe("typescript");
    expect(languageForPath("README.md")).toBe("markdown");
    expect(languageForPath("Makefile")).toBeNull();
  });

  it("renders code immediately and copies on click", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(<CodeBlock code="const x = 1;" language="ts" />);
    expect(screen.getByText("typescript")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenCalledWith("const x = 1;");
  });
});
