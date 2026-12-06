import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createWindowStateStore,
  normalizeWindowState,
  type DisplayArea,
  type WindowStateStorage,
} from "./windowState.js";

const PRIMARY_DISPLAY: DisplayArea = { x: 0, y: 0, width: 1920, height: 1080 };
const SECONDARY_DISPLAY: DisplayArea = { x: 1920, y: 0, width: 1440, height: 900 };

describe("normalizeWindowState", () => {
  it("falls back to 1440x900 when raw state is missing or malformed", () => {
    expect(normalizeWindowState(null, [PRIMARY_DISPLAY])).toEqual({
      width: 1440,
      height: 900,
      maximized: false,
    });
    expect(normalizeWindowState("corrupt", [PRIMARY_DISPLAY])).toEqual({
      width: 1440,
      height: 900,
      maximized: false,
    });
  });

  it("clamps below-minimum dimensions up to 900x600 and shrinks oversized windows to display", () => {
    expect(
      normalizeWindowState({ width: 400, height: 300, x: 50, y: 50, maximized: false }, [
        PRIMARY_DISPLAY,
      ]),
    ).toEqual({
      width: 900,
      height: 600,
      x: 50,
      y: 50,
      maximized: false,
    });

    const laptop: DisplayArea = { x: 0, y: 0, width: 1280, height: 720 };
    expect(normalizeWindowState({ width: 1600, height: 1000, maximized: false }, [laptop])).toEqual(
      {
        width: 1280,
        height: 720,
        maximized: false,
      },
    );
  });

  it("recenters windows saved on an unplugged or off-screen display onto the primary display", () => {
    const recovered = normalizeWindowState(
      { width: 1200, height: 800, x: 2500, y: 120, maximized: false },
      [PRIMARY_DISPLAY],
    );

    expect(recovered).toEqual({
      width: 1200,
      height: 800,
      x: 360,
      y: 140,
      maximized: false,
    });

    const negativeOffscreen = normalizeWindowState(
      { width: 1200, height: 800, x: -3000, y: -500, maximized: true },
      [PRIMARY_DISPLAY],
    );
    expect(negativeOffscreen.x).toBe(360);
    expect(negativeOffscreen.y).toBe(140);
    expect(negativeOffscreen.maximized).toBe(true);
  });

  it("preserves valid coordinates on a connected secondary monitor", () => {
    expect(
      normalizeWindowState({ width: 1200, height: 800, x: 2000, y: 50, maximized: false }, [
        PRIMARY_DISPLAY,
        SECONDARY_DISPLAY,
      ]),
    ).toEqual({
      width: 1200,
      height: 800,
      x: 2000,
      y: 50,
      maximized: false,
    });
  });
});

describe("createWindowStateStore", () => {
  it("persists and reloads window state via injectable storage", () => {
    const files = new Map<string, string>();
    const storage: WindowStateStorage = {
      read: (path) => files.get(path) ?? null,
      write: (path, content) => {
        files.set(path, content);
      },
    };
    const store = createWindowStateStore("C:/chorus-data", storage);

    expect(store.filePath).toBe(join("C:/chorus-data", "window-state.json"));
    expect(store.load([PRIMARY_DISPLAY])).toEqual({
      width: 1440,
      height: 900,
      maximized: false,
    });

    store.save({ width: 1300, height: 820, x: 120, y: 80, maximized: true });
    expect(store.load([PRIMARY_DISPLAY])).toEqual({
      width: 1300,
      height: 820,
      x: 120,
      y: 80,
      maximized: true,
    });
  });

  it("recovers gracefully from corrupt JSON on disk", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "chorus-win-state-"));
    try {
      const store = createWindowStateStore(tempDir);
      store.save({ width: 1100, height: 700, x: 10, y: 20, maximized: false });
      expect(store.load([PRIMARY_DISPLAY])).toEqual({
        width: 1100,
        height: 700,
        x: 10,
        y: 20,
        maximized: false,
      });

      const corruptStore = createWindowStateStore(tempDir, {
        read: () => "{not valid json",
        write: () => {},
      });
      expect(corruptStore.load([PRIMARY_DISPLAY])).toEqual({
        width: 1440,
        height: 900,
        maximized: false,
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
