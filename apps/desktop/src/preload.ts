import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import { DESKTOP_NAVIGATE_CHANNEL } from "./navigationPolicy.js";

export const DESKTOP_PRELOAD_VERSION = "0.1.0";

export interface ChorusDesktopBridge {
  readonly isDesktop: true;
  readonly platform: NodeJS.Platform;
  readonly version: string;
  onNavigate(callback: (route: string) => void): () => void;
}

export function createChorusDesktopBridge(): ChorusDesktopBridge {
  return Object.freeze({
    isDesktop: true as const,
    platform: process.platform,
    version: DESKTOP_PRELOAD_VERSION,
    onNavigate(callback: (route: string) => void): () => void {
      if (typeof callback !== "function") {
        throw new TypeError("onNavigate callback must be a function");
      }
      const listener = (_event: IpcRendererEvent, route: unknown): void => {
        if (typeof route === "string") {
          callback(route);
        }
      };
      ipcRenderer.on(DESKTOP_NAVIGATE_CHANNEL, listener);
      return () => {
        ipcRenderer.removeListener(DESKTOP_NAVIGATE_CHANNEL, listener);
      };
    },
  });
}

if (
  contextBridge !== undefined &&
  typeof contextBridge.exposeInMainWorld === "function" &&
  ipcRenderer !== undefined
) {
  contextBridge.exposeInMainWorld("chorusDesktop", createChorusDesktopBridge());
}
