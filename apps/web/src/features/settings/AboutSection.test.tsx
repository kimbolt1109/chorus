import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { AboutSection } from "./AboutSection";

afterEach(cleanup);

function packageVersion(): string {
  const manifest = join(process.cwd(), "package.json");
  const parsed = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
  return parsed.version;
}

describe("AboutSection", () => {
  it("shows the version from the web package manifest", () => {
    render(<AboutSection />);
    expect(screen.getByText(packageVersion())).toBeTruthy();
  });

  it("credits the Tauri shell and the Node.js runtime the installer carries, not Electron", () => {
    render(<AboutSection />);
    const licenses = screen.getByLabelText("Open-source licenses");
    expect(licenses.textContent).toContain("Tauri");
    expect(licenses.textContent).toContain("Node.js");
    expect(licenses.textContent).toContain("uqr");
    expect(licenses.textContent).not.toContain("Electron");
  });
});
