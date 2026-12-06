import { existsSync } from "node:fs";

import type { MenuItemConstructorOptions, NativeImage } from "electron";

const FALLBACK_TRAY_ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAQklEQVR42mNggAIbe7f/pGAGdKCta/SfFMyAbDOpmmEY7BJ8BrSt/Q/Gw8gAdD71DSCkYdQAMmKBqKRMcWaiNDsDALxYw7CC20ICAAAAAElFTkSuQmCC";

export interface TrayActions {
  onShow: () => void;
  onNewThread: () => void;
  onSettings: () => void;
  onQuit: () => void;
}

export interface TrayLike {
  setToolTip(toolTip: string): void;
  setContextMenu(menu: unknown): void;
  on(event: "click" | "double-click", listener: () => void): unknown;
  destroy(): void;
}

export interface TrayElectronDeps {
  Tray: new (icon: NativeImage) => TrayLike;
  Menu: { buildFromTemplate(template: MenuItemConstructorOptions[]): unknown };
  nativeImage: {
    createFromPath(imagePath: string): NativeImage;
    createFromDataURL(dataUrl: string): NativeImage;
  };
  platform?: NodeJS.Platform;
  fileExists?: (filePath: string) => boolean;
}

export interface TrayHandle {
  destroy(): void;
}

export function buildTrayMenuTemplate(actions: TrayActions): MenuItemConstructorOptions[] {
  return [
    { label: "Show Chorus", click: () => actions.onShow() },
    { label: "New thread", click: () => actions.onNewThread() },
    { label: "Settings", click: () => actions.onSettings() },
    { type: "separator" },
    { label: "Quit Chorus", click: () => actions.onQuit() },
  ];
}

export function resolveTrayImage(
  deps: Pick<TrayElectronDeps, "nativeImage" | "platform" | "fileExists">,
  iconPaths: readonly string[],
): NativeImage {
  const fileExists = deps.fileExists ?? existsSync;
  const targetSize = (deps.platform ?? process.platform) === "darwin" ? 16 : 32;

  for (const candidate of iconPaths) {
    if (!fileExists(candidate)) continue;
    const loaded = deps.nativeImage.createFromPath(candidate);
    if (!loaded.isEmpty()) {
      return loaded.resize({ width: targetSize, height: targetSize });
    }
  }

  return deps.nativeImage.createFromDataURL(FALLBACK_TRAY_ICON_DATA_URL);
}

export function createTrayIcon(
  deps: TrayElectronDeps,
  iconPaths: readonly string[],
  actions: TrayActions,
): TrayHandle {
  const icon = resolveTrayImage(deps, iconPaths);
  const tray = new deps.Tray(icon);
  const menu = deps.Menu.buildFromTemplate(buildTrayMenuTemplate(actions));

  tray.setToolTip("Chorus");
  tray.setContextMenu(menu);
  tray.on("click", () => actions.onShow());
  tray.on("double-click", () => actions.onShow());

  let destroyed = false;
  return {
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      tray.destroy();
    },
  };
}
