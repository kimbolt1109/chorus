import type { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

import { openInBrowser } from "./browser.js";

function browser() {
  const spawnFn = vi.fn<(...args: unknown[]) => unknown>(() => ({ unref: () => undefined }));
  const open = (url: string, platform: NodeJS.Platform = "win32") =>
    openInBrowser(
      url,
      { SystemRoot: "D:\\Win" },
      { platform, spawnFn: spawnFn as unknown as typeof spawn },
    );
  return { spawnFn, open };
}

describe("openInBrowser", () => {
  it("starts a Windows program by its full path, with the address whole and no shell", () => {
    const { spawnFn, open } = browser();
    const url = "https://example.test/pr/7?a=1&calc.exe&b=%PATH%";
    expect(open(url)).toBe(true);
    expect(spawnFn).toHaveBeenCalledExactlyOnceWith(
      "D:\\Win\\System32\\rundll32.exe",
      ["url.dll,FileProtocolHandler", url],
      { detached: true, stdio: "ignore" },
    );
  });

  it("does not ask for a hidden window, which the browser would start in too", () => {
    const { spawnFn, open } = browser();
    open("https://example.test/pr/7");
    expect(spawnFn.mock.calls[0]?.[2]).not.toHaveProperty("windowsHide", true);
  });

  it("encodes what could end the address early", () => {
    const { spawnFn, open } = browser();
    open('https://example.test/a b" & calc');
    expect(spawnFn.mock.calls[0]?.[1]).toEqual([
      "url.dll,FileProtocolHandler",
      "https://example.test/a%20b%22%20&%20calc",
    ]);
  });

  it("uses the system's own opener elsewhere", () => {
    const { spawnFn, open } = browser();
    open("http://127.0.0.1:9/", "darwin");
    open("http://127.0.0.1:9/", "linux");
    expect(spawnFn.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ["open", ["http://127.0.0.1:9/"]],
      ["xdg-open", ["http://127.0.0.1:9/"]],
    ]);
  });

  it.each(["file:///C:/Windows/System32/calc.exe", "ms-settings:about", "C:\\a.exe", "-a", ""])(
    "opens nothing but web addresses: %s",
    (url) => {
      const { spawnFn, open } = browser();
      expect(open(url)).toBe(false);
      expect(spawnFn).not.toHaveBeenCalled();
    },
  );
});
