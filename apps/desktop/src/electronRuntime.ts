import type { BrowserWindowConstructorOptions, Rectangle } from "electron";

import type { TrayElectronDeps } from "./trayIcon.js";
import type { DisplayArea } from "./windowState.js";

export interface WebContentsLike {
  setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void;
  on(
    event: "will-navigate",
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): unknown;
  on(event: "will-attach-webview", listener: (event: { preventDefault(): void }) => void): unknown;
  send(channel: string, ...args: unknown[]): void;
  sendInputEvent?(event: {
    type: "keyDown" | "keyUp";
    keyCode: string;
    modifiers?: Array<"control" | "meta">;
  }): void;
}

export interface BrowserWindowLike {
  readonly webContents: WebContentsLike;
  loadURL(url: string): Promise<void>;
  show(): void;
  focus(): void;
  restore(): void;
  maximize(): void;
  isMinimized(): boolean;
  isMaximized(): boolean;
  isFocused(): boolean;
  isDestroyed(): boolean;
  getBounds(): Rectangle;
  getNormalBounds(): Rectangle;
  once(event: "ready-to-show", listener: () => void): unknown;
  on(
    event: "resize" | "move" | "maximize" | "unmaximize" | "close" | "closed",
    listener: () => void,
  ): unknown;
}

export interface NotificationLike {
  on(event: "click", listener: () => void): unknown;
  show(): void;
}

export interface DesktopElectronApi extends TrayElectronDeps {
  app: {
    readonly isPackaged?: boolean;
    requestSingleInstanceLock(): boolean;
    whenReady(): Promise<void>;
    quit(): void;
    setAppUserModelId?(id: string): void;
    on(event: "second-instance" | "window-all-closed" | "activate", listener: () => void): unknown;
    on(event: "before-quit", listener: (event: { preventDefault(): void }) => void): unknown;
  };
  BrowserWindow: new (options: BrowserWindowConstructorOptions) => BrowserWindowLike;
  Notification: (new (options: { title: string; body: string }) => NotificationLike) & {
    isSupported(): boolean;
  };
  screen: { getAllDisplays(): Array<{ workArea: DisplayArea }> };
  shell: { openExternal(url: string): Promise<void> };
  /** The OS appearance, so the window background matches the page before it paints. */
  nativeTheme?: { readonly shouldUseDarkColors: boolean };
  dialog?: {
    showErrorBox?(title: string, content: string): void;
    showMessageBoxSync?(options: {
      type?: "question";
      buttons: string[];
      defaultId?: number;
      cancelId?: number;
      title?: string;
      message: string;
    }): number;
  };
}

export async function loadElectronRuntime(): Promise<DesktopElectronApi> {
  const mod = (await import("electron")) as unknown as
    DesktopElectronApi | { default: DesktopElectronApi };
  return "app" in mod ? mod : mod.default;
}
