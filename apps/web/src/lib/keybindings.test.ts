import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ariaKeyShortcuts,
  bindingConflicts,
  bindingForCommand,
  chordFromKeyboardEvent,
  chordLabel,
  defaultChord,
  evaluateWhen,
  KEYBINDING_CONTEXT_KEYS,
  keybindingContext,
  nextKeybindings,
  type KeybindingContext,
} from "./keybindings";

const emptyContext = Object.fromEntries(
  KEYBINDING_CONTEXT_KEYS.map((key) => [key, false]),
) as KeybindingContext;

function context(overrides: Partial<KeybindingContext>): KeybindingContext {
  return { ...emptyContext, ...overrides };
}

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  vi.spyOn(window, "matchMedia").mockImplementation((media) =>
    Object.assign(new EventTarget(), {
      matches: false,
      media,
      onchange: null,
      addListener() {},
      removeListener() {},
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("evaluateWhen", () => {
  it("treats an empty clause as always true", () => {
    expect(evaluateWhen("", emptyContext)).toBe(true);
    expect(evaluateWhen("   ", emptyContext)).toBe(true);
  });

  it("reads a single documented key, defaulting unknown keys to false", () => {
    expect(evaluateWhen("terminalFocus", context({ terminalFocus: true }))).toBe(true);
    expect(evaluateWhen("terminalFocus", emptyContext)).toBe(false);
    expect(evaluateWhen("notADocumentedKey", context({ terminalFocus: true }))).toBe(false);
  });

  it("negates with ! and both sides of && and ||", () => {
    expect(evaluateWhen("!terminalFocus", emptyContext)).toBe(true);
    expect(evaluateWhen("!terminalFocus", context({ terminalFocus: true }))).toBe(false);
    expect(evaluateWhen("terminalFocus && editableFocus", context({ terminalFocus: true }))).toBe(
      false,
    );
    expect(
      evaluateWhen(
        "terminalFocus && editableFocus",
        context({ terminalFocus: true, editableFocus: true }),
      ),
    ).toBe(true);
    expect(evaluateWhen("terminalFocus || editableFocus", context({ editableFocus: true }))).toBe(
      true,
    );
    expect(evaluateWhen("terminalFocus || editableFocus", emptyContext)).toBe(false);
  });

  it("honours parentheses and binds && tighter than ||", () => {
    expect(
      evaluateWhen(
        "terminalFocus || editableFocus && previewFocus",
        context({ terminalFocus: true }),
      ),
    ).toBe(true);
    expect(
      evaluateWhen(
        "(terminalFocus || editableFocus) && previewFocus",
        context({ terminalFocus: true }),
      ),
    ).toBe(false);
    expect(
      evaluateWhen(
        "!(terminalFocus && editableFocus) && usagePageOpen",
        context({ usagePageOpen: true, terminalFocus: true }),
      ),
    ).toBe(true);
  });

  it.each([
    "!",
    "(terminalFocus",
    "terminalFocus ||",
    "terminalFocus &&",
    "()",
    "!(",
    "terminalFocus)",
  ])("rejects the malformed clause %j as false instead of mis-parsing it", (expr) => {
    const allTrue = context(Object.fromEntries(KEYBINDING_CONTEXT_KEYS.map((key) => [key, true])));
    expect(evaluateWhen(expr, allTrue)).toBe(false);
    expect(evaluateWhen(expr, emptyContext)).toBe(false);
  });

  it("never reads a dangling negation as true", () => {
    expect(evaluateWhen("!", emptyContext)).toBe(false);
    expect(evaluateWhen("!!", emptyContext)).toBe(false);
  });

  it("evaluates the shipped usage.open clause", () => {
    expect(evaluateWhen("!terminalFocus && !editableFocus", emptyContext)).toBe(true);
    expect(evaluateWhen("!terminalFocus && !editableFocus", context({ terminalFocus: true }))).toBe(
      false,
    );
    expect(evaluateWhen("!terminalFocus && !editableFocus", context({ editableFocus: true }))).toBe(
      false,
    );
  });
});

describe("binding resolution", () => {
  it("uses the shipped chord when the command has no override", () => {
    expect(bindingForCommand("palette.open", {})).toBe("Mod+K");
    expect(bindingForCommand("palette.open", { "usage.open": "Mod+Shift+U" })).toBe("Mod+K");
  });

  it("lets a string override replace the default and null unbind the command", () => {
    expect(bindingForCommand("usage.open", { "usage.open": "Mod+Shift+U" })).toBe("Mod+Shift+U");
    expect(bindingForCommand("thread.stop", { "thread.stop": "Mod+Shift+S" })).toBe("Mod+Shift+S");
    expect(bindingForCommand("sidebar.toggle", { "sidebar.toggle": null })).toBeNull();
  });

  it("returns an override in canonical case so callers never see a lowercase Mod", () => {
    expect(bindingForCommand("usage.open", { "usage.open": "mod+shift+u" })).toBe("Mod+Shift+U");
    expect(bindingForCommand("usage.open", { "usage.open": "MOD+ALT+k" })).toBe("Mod+Alt+K");
    expect(bindingForCommand("navigation.back", { "navigation.back": "Mod+[" })).toBe("Mod+[");
    expect(bindingForCommand("focus.nextRegion", { "focus.nextRegion": "f6" })).toBe("f6");
  });

  it("builds aria-keyshortcuts with the platform modifier and nothing for an unbound command", () => {
    expect(ariaKeyShortcuts("Mod+Shift+K")).toBe("Control+Shift+K");
    expect(ariaKeyShortcuts("mod+shift+k")).toBe("Control+Shift+K");
    expect(ariaKeyShortcuts(null)).toBeUndefined();
    expect(ariaKeyShortcuts(undefined)).toBeUndefined();
    expect(ariaKeyShortcuts("")).toBeUndefined();
    expect(ariaKeyShortcuts("  ")).toBeUndefined();
    vi.restoreAllMocks();
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    expect(ariaKeyShortcuts("Mod+K")).toBe("Meta+K");
  });

  it("keeps thread.stop unbound until the person binds it", () => {
    expect(defaultChord("thread.stop")).toBeNull();
  });

  it("ships Mod+N on desktop and Mod+Alt+N in the browser for a new thread", () => {
    expect(defaultChord("chat.new")).toBe("Mod+Alt+N");
    vi.restoreAllMocks();
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const host = window as { chrome?: { webview?: unknown } };
    host.chrome = { webview: {} };
    try {
      expect(defaultChord("chat.new")).toBe("Mod+N");
    } finally {
      delete host.chrome;
    }
  });
});

describe("bindingConflicts", () => {
  it("reports no conflict for the shipped defaults", () => {
    expect(bindingConflicts({})).toEqual([]);
  });

  it("reports both commands sharing one chord, ignoring case", () => {
    const conflicts = bindingConflicts({ "usage.open": "mod+k" });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.commandIds).toEqual(["palette.open", "usage.open"]);
  });

  it("labels a conflict with the human-cased chord, not the lowercased lookup key", () => {
    expect(bindingConflicts({ "usage.open": "Mod+K" })[0]?.chord).toBe("Mod+K");
    expect(
      bindingConflicts({ "palette.open": "mod+shift+u", "usage.open": "MOD+SHIFT+U" }),
    ).toEqual([{ chord: "Mod+Shift+U", commandIds: ["palette.open", "usage.open"] }]);
  });

  it("ignores unbound commands when checking duplicates", () => {
    expect(
      bindingConflicts({
        "thread.stop": null,
        "navigation.back": null,
        "navigation.forward": null,
      }),
    ).toEqual([]);
  });
});

describe("nextKeybindings", () => {
  it("adds one override without dropping the others", () => {
    expect(
      nextKeybindings({ "usage.open": "Mod+Shift+U" }, "sidebar.toggle", "Mod+Shift+B"),
    ).toEqual({ "usage.open": "Mod+Shift+U", "sidebar.toggle": "Mod+Shift+B" });
  });

  it("keeps null as unbound and drops a reset so the shipped chord applies again", () => {
    expect(nextKeybindings({ "sidebar.toggle": "Mod+Shift+B" }, "panel.toggle", null)).toEqual({
      "sidebar.toggle": "Mod+Shift+B",
      "panel.toggle": null,
    });
    expect(
      nextKeybindings({ "sidebar.toggle": "Mod+Shift+B" }, "sidebar.toggle", undefined),
    ).toEqual({});
  });
});

describe("chordFromKeyboardEvent", () => {
  it("uses Mod for the platform modifier and orders Alt then Shift", () => {
    expect(
      chordFromKeyboardEvent({
        key: "p",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        platform: "Win32",
      }),
    ).toBe("Mod+Shift+P");
    expect(
      chordFromKeyboardEvent({
        key: "k",
        ctrlKey: false,
        metaKey: true,
        altKey: false,
        shiftKey: false,
        platform: "MacIntel",
      }),
    ).toBe("Mod+K");
    expect(
      chordFromKeyboardEvent({
        key: "a",
        ctrlKey: true,
        metaKey: false,
        altKey: true,
        shiftKey: true,
        platform: "Win32",
      }),
    ).toBe("Mod+Alt+Shift+A");
  });

  it("maps punctuation and named keys onto the chord vocabulary", () => {
    expect(
      chordFromKeyboardEvent({
        key: "[",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        platform: "Win32",
      }),
    ).toBe("Mod+[");
    expect(
      chordFromKeyboardEvent({
        key: "Escape",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        platform: "Win32",
      }),
    ).toBe("Esc");
    expect(
      chordFromKeyboardEvent({
        key: "F6",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        platform: "Win32",
      }),
    ).toBe("F6");
  });

  it("records the physical digit for Shift+Digit so Mod+Shift+1 is not stored as Mod+Shift+!", () => {
    expect(
      chordFromKeyboardEvent({
        key: "!",
        code: "Digit1",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        platform: "Win32",
      }),
    ).toBe("Mod+Shift+1");
    expect(
      chordFromKeyboardEvent({
        key: "!",
        code: "Digit1",
        ctrlKey: false,
        metaKey: true,
        altKey: false,
        shiftKey: true,
        platform: "MacIntel",
      }),
    ).toBe("Mod+Shift+1");
  });

  it("records the physical letter when Option turns the key into a symbol", () => {
    expect(
      chordFromKeyboardEvent({
        key: "\u02da",
        code: "KeyK",
        ctrlKey: false,
        metaKey: true,
        altKey: true,
        shiftKey: false,
        platform: "MacIntel",
      }),
    ).toBe("Mod+Alt+K");
  });

  it("keeps the printed letter on a non-QWERTY layout so recording matches the shortcut matcher", () => {
    expect(
      chordFromKeyboardEvent({
        key: "O",
        code: "KeyS",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        platform: "Win32",
      }),
    ).toBe("Mod+Shift+O");
  });

  it("keeps Cmd as a separate modifier beside Mod on Windows and Linux", () => {
    expect(
      chordFromKeyboardEvent({
        key: "k",
        ctrlKey: true,
        metaKey: true,
        altKey: false,
        shiftKey: false,
        platform: "Win32",
      }),
    ).toBe("Mod+Cmd+K");
    expect(
      chordFromKeyboardEvent({
        key: "k",
        ctrlKey: false,
        metaKey: true,
        altKey: false,
        shiftKey: false,
        platform: "Linux x86_64",
      }),
    ).toBe("Cmd+K");
  });

  it("keeps Ctrl as a separate modifier beside Mod on macOS", () => {
    expect(
      chordFromKeyboardEvent({
        key: "k",
        ctrlKey: true,
        metaKey: true,
        altKey: false,
        shiftKey: false,
        platform: "MacIntel",
      }),
    ).toBe("Mod+Ctrl+K");
    expect(
      chordFromKeyboardEvent({
        key: "k",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        platform: "MacIntel",
      }),
    ).toBe("Ctrl+K");
  });

  it("returns null while only modifiers are held or the key is +", () => {
    expect(
      chordFromKeyboardEvent({
        key: "Control",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        platform: "Win32",
      }),
    ).toBeNull();
    expect(
      chordFromKeyboardEvent({
        key: "+",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        platform: "Win32",
      }),
    ).toBeNull();
  });
});

describe("keybindingContext and labels", () => {
  it("reports the web surface with nothing open and no focus", () => {
    const live = keybindingContext();
    expect(live).toEqual({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      rightPanelOpen: false,
      usagePageOpen: false,
      composerFocus: false,
      turnRunning: false,
      composerEmpty: true,
      editableFocus: false,
      isWeb: true,
      isDesktop: false,
    });
  });

  it("marks an editable control and running turn from the live DOM", () => {
    document.body.innerHTML =
      '<div class="composer"><textarea class="composer__text"></textarea></div><div class="composer--busy"></div>';
    const field = document.querySelector("textarea");
    field?.focus();
    const live = keybindingContext();
    expect(live.editableFocus).toBe(true);
    expect(live.composerFocus).toBe(true);
    expect(live.composerEmpty).toBe(true);
    expect(live.turnRunning).toBe(true);
    document.body.innerHTML = "";
  });

  it("only counts a terminal or preview that is not inside a hidden ancestor", () => {
    document.body.innerHTML =
      '<aside hidden><div class="term"></div><div class="panel__preview"></div></aside>';
    expect(keybindingContext()).toMatchObject({ terminalOpen: false, previewOpen: false });
    document.body.innerHTML =
      '<aside><div class="term"></div><div class="panel__preview"></div></aside>';
    expect(keybindingContext()).toMatchObject({ terminalOpen: true, previewOpen: true });
    document.body.innerHTML = "";
  });

  it("reads the usage page from .usage-page and ignores a hidden one", () => {
    document.body.innerHTML = '<div class="usage-page"></div>';
    expect(keybindingContext().usagePageOpen).toBe(true);
    document.body.innerHTML = '<div hidden><div class="usage-page"></div></div>';
    expect(keybindingContext().usagePageOpen).toBe(false);
    document.body.innerHTML = '<div class="usage"></div>';
    expect(keybindingContext().usagePageOpen).toBe(false);
    document.body.innerHTML = "";
  });

  it("detects composer focus on the field itself and on a field inside the composer text wrapper", () => {
    document.body.innerHTML = '<textarea class="composer__text"></textarea><textarea></textarea>';
    document.querySelector<HTMLTextAreaElement>(".composer__text")?.focus();
    expect(keybindingContext().composerFocus).toBe(true);
    document.querySelector<HTMLTextAreaElement>("textarea:not(.composer__text)")?.focus();
    expect(keybindingContext().composerFocus).toBe(false);
    document.body.innerHTML = '<div class="composer__text"><textarea></textarea></div>';
    document.querySelector("textarea")?.focus();
    expect(keybindingContext().composerFocus).toBe(true);
    document.body.innerHTML = "";
  });

  it("renders the platform modifier name in the chord label", () => {
    vi.restoreAllMocks();
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    expect(chordLabel("Mod+Shift+U")).toBe("Cmd+Shift+U");
  });

  it("treats the Mod name case-insensitively in the chord label", () => {
    expect(chordLabel("mod+shift+u")).toBe("Ctrl+Shift+U");
    expect(chordLabel("MOD+k")).toBe("Ctrl+K");
    vi.restoreAllMocks();
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    expect(chordLabel("mod+alt+k")).toBe("Cmd+Alt+K");
    expect(chordLabel("Mod+Esc")).toBe("Cmd+Esc");
  });
});
