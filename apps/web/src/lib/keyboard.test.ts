import { afterEach, expect, it, vi } from "vitest";

import {
  isDesktopShell,
  isOwnKeyEvent,
  isSendKey,
  newThreadBinding,
  platformModifier,
} from "./keyboard";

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

it("sends with the key the owner chose, and leaves the other one to a new line", () => {
  const plain = { key: "Enter", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  expect(isSendKey(plain, "enter")).toBe(true);
  expect(isSendKey({ ...plain, shiftKey: true }, "enter")).toBe(false);
  expect(isSendKey({ ...plain, ctrlKey: true }, "enter")).toBe(false);
  expect(isSendKey({ ...plain, key: "a" }, "enter")).toBe(false);
  expect(isSendKey(plain, "mod-enter")).toBe(false);
  expect(isSendKey({ ...plain, ctrlKey: true }, "mod-enter")).toBe(true);
  expect(isSendKey({ ...plain, metaKey: true }, "mod-enter")).toBe(false);
  platform.mockReturnValue("MacIntel");
  expect(isSendKey({ ...plain, metaKey: true }, "mod-enter")).toBe(true);
});

it("treats an Electron user agent as a browser tab, since there is no Electron app any more", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 Electron/37.1.0");
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList);
  expect(isDesktopShell()).toBe(false);
  expect(newThreadBinding()).toBe("Mod+Alt+N");
});

it("uses the standalone binding in the Tauri shell's WebView2 window", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 Chrome/135.0.0.0 Edg/135.0");
  const host = window as { chrome?: { webview?: unknown } };
  host.chrome = { webview: {} };
  try {
    expect(isDesktopShell()).toBe(true);
    expect(newThreadBinding()).toBe("Mod+N");
  } finally {
    delete host.chrome;
  }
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

it("treats a key event as its own only when the target is inside the handler element", () => {
  document.body.innerHTML =
    '<div id="panel"><button id="inside">in</button></div>' +
    '<dialog id="portaled" open><button id="modal-button">modal</button></dialog>';
  const panel = document.getElementById("panel") as HTMLElement;
  const inside = document.getElementById("inside") as HTMLElement;
  const modalButton = document.getElementById("modal-button") as HTMLElement;

  expect(isOwnKeyEvent({ currentTarget: panel, target: inside })).toBe(true);
  expect(isOwnKeyEvent({ currentTarget: panel, target: panel })).toBe(true);
  // React bubbles a portaled dialog's events to its React ancestors, which must ignore them.
  expect(isOwnKeyEvent({ currentTarget: panel, target: modalButton })).toBe(false);
  expect(isOwnKeyEvent({ currentTarget: panel, target: document })).toBe(false);
  document.body.innerHTML = "";
});

it("accepts a dialog's own events, including a handler that lives inside the dialog", () => {
  document.body.innerHTML =
    '<dialog id="outer" open><form id="form"><button id="ok">ok</button></form>' +
    '<dialog id="nested" open><button id="deep">deep</button></dialog></dialog>';
  const outer = document.getElementById("outer") as HTMLElement;
  const form = document.getElementById("form") as HTMLElement;
  const ok = document.getElementById("ok") as HTMLElement;
  const deep = document.getElementById("deep") as HTMLElement;

  expect(isOwnKeyEvent({ currentTarget: outer, target: ok })).toBe(true);
  expect(isOwnKeyEvent({ currentTarget: form, target: ok })).toBe(true);
  expect(isOwnKeyEvent({ currentTarget: outer, target: outer })).toBe(true);
  // A nested dialog is another dialog: the outer one does not own its keystrokes.
  expect(isOwnKeyEvent({ currentTarget: form, target: deep })).toBe(false);
  document.body.innerHTML = "";
});
