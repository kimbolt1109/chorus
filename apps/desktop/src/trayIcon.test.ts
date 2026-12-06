import type { MenuItemConstructorOptions, NativeImage } from "electron";
import { describe, expect, it, vi } from "vitest";

import {
  buildTrayMenuTemplate,
  createTrayIcon,
  resolveTrayImage,
  type TrayElectronDeps,
  type TrayLike,
} from "./trayIcon.js";

function makeFakeImage(empty: boolean, tag: string): NativeImage {
  return {
    isEmpty: () => empty,
    resize: vi.fn(() => makeFakeImage(empty, `${tag}:resized`)),
    toDataURL: () => tag,
  } as unknown as NativeImage;
}

describe("buildTrayMenuTemplate", () => {
  it("builds the expected menu items and wires callbacks", () => {
    const actions = {
      onShow: vi.fn(),
      onNewThread: vi.fn(),
      onSettings: vi.fn(),
      onQuit: vi.fn(),
    };
    const template = buildTrayMenuTemplate(actions);

    expect(template.map((item) => item.label ?? item.type)).toEqual([
      "Show Chorus",
      "New thread",
      "Settings",
      "separator",
      "Quit Chorus",
    ]);

    template[0]?.click?.(undefined as never, undefined as never, undefined as never);
    template[1]?.click?.(undefined as never, undefined as never, undefined as never);
    template[2]?.click?.(undefined as never, undefined as never, undefined as never);
    template[4]?.click?.(undefined as never, undefined as never, undefined as never);

    expect(actions.onShow).toHaveBeenCalledTimes(1);
    expect(actions.onNewThread).toHaveBeenCalledTimes(1);
    expect(actions.onSettings).toHaveBeenCalledTimes(1);
    expect(actions.onQuit).toHaveBeenCalledTimes(1);
  });
});

describe("resolveTrayImage and createTrayIcon", () => {
  it("loads the first existing icon file and falls back to an embedded PNG data URL", () => {
    const fromPath = vi.fn(() => makeFakeImage(false, "file-icon"));
    const fromDataUrl = vi.fn(() => makeFakeImage(false, "fallback-icon"));

    const loaded = resolveTrayImage(
      {
        nativeImage: { createFromPath: fromPath, createFromDataURL: fromDataUrl },
        fileExists: (p) => p.endsWith("icon-192.png"),
        platform: "win32",
      },
      ["/missing.png", "/web/icon-192.png"],
    );
    expect(fromPath).toHaveBeenCalledWith("/web/icon-192.png");
    expect(loaded.toDataURL()).toBe("file-icon:resized");
    expect(fromDataUrl).not.toHaveBeenCalled();

    const fallback = resolveTrayImage(
      {
        nativeImage: { createFromPath: fromPath, createFromDataURL: fromDataUrl },
        fileExists: () => false,
      },
      ["/missing.png"],
    );
    expect(fromDataUrl).toHaveBeenCalledWith(expect.stringMatching(/^data:image\/png;base64,/));
    expect(fallback.toDataURL()).toBe("fallback-icon");
  });

  it("wires tooltip, menu, click show handler, and idempotent destroy", () => {
    const listeners = new Map<string, () => void>();
    const trayInstance: TrayLike = {
      setToolTip: vi.fn(),
      setContextMenu: vi.fn(),
      on: vi.fn((event, listener) => {
        listeners.set(event, listener);
      }),
      destroy: vi.fn(),
    };
    const deps: TrayElectronDeps = {
      Tray: vi.fn(function () {
        return trayInstance;
      }) as unknown as TrayElectronDeps["Tray"],
      Menu: {
        buildFromTemplate: vi.fn((t: MenuItemConstructorOptions[]) => ({ items: t })),
      },
      nativeImage: {
        createFromPath: () => makeFakeImage(true, "empty"),
        createFromDataURL: () => makeFakeImage(false, "fallback"),
      },
      fileExists: () => false,
    };
    const onShow = vi.fn();

    const handle = createTrayIcon(deps, [], {
      onShow,
      onNewThread: vi.fn(),
      onSettings: vi.fn(),
      onQuit: vi.fn(),
    });

    expect(trayInstance.setToolTip).toHaveBeenCalledWith("Chorus");
    expect(trayInstance.setContextMenu).toHaveBeenCalledTimes(1);
    listeners.get("click")?.();
    expect(onShow).toHaveBeenCalledTimes(1);

    handle.destroy();
    handle.destroy();
    expect(trayInstance.destroy).toHaveBeenCalledTimes(1);
  });
});
