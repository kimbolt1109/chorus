import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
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

  it("keeps thread.stop unbound until the person binds it", () => {
    expect(defaultChord("thread.stop")).toBeNull();
  });

  it("ships Mod+N on desktop and Mod+Alt+N in the browser for a new thread", () => {
    expect(defaultChord("chat.new")).toBe("Mod+Alt+N");
    vi.restoreAllMocks();
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Chorus/1.0 Electron/33.0.0");
    expect(defaultChord("chat.new")).toBe("Mod+N");
  });
});

describe("bindingConflicts", () => {
  it("reports no conflict for the shipped defaults", () => {
    expect(bindingConflicts({})).toEqual([]);
  });

  it("reports both commands sharing one chord, ignoring case", () => {
    const conflicts = bindingConflicts({ "usage.open": "Mod+K" });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.chord).toBe("mod+k");
    expect(conflicts[0]?.commandIds).toEqual(["palette.open", "usage.open"]);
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

  it("renders the platform modifier name in the chord label", () => {
    vi.restoreAllMocks();
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    expect(chordLabel("Mod+Shift+U")).toBe("Cmd+Shift+U");
  });
});
