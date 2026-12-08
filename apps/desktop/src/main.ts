import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { BrowserWindowConstructorOptions } from "electron";

import { loadDesktopConfig, type DesktopConfig } from "./config.js";
import {
  loadElectronRuntime,
  type BrowserWindowLike,
  type DesktopElectronApi,
} from "./electronRuntime.js";
import {
  buildLaunchUrl,
  buildRouteUrl,
  decideNavigationAction,
  DESKTOP_NAVIGATE_CHANNEL,
} from "./navigationPolicy.js";
import {
  createNotificationWatcher,
  type DesktopNotificationPayload,
  type NotificationWatcher,
} from "./notificationWatcher.js";
import {
  createServerSupervisor,
  type ServerSupervisor,
  type StartedServer,
} from "./serverSupervisor.js";
import { createTrayIcon, type TrayHandle } from "./trayIcon.js";
import { createWindowStateStore, type WindowState, type WindowStateStore } from "./windowState.js";

export const DESKTOP_APP_NAME = "Chorus";

/** The page background (--bg) in each appearance, shown until the first paint. */
const WINDOW_BACKGROUND = { dark: "#141622", light: "#e6eefc" } as const;
const MIN_WINDOW_WIDTH = 900;
const MIN_WINDOW_HEIGHT = 600;
const BOUNDS_SAVE_DEBOUNCE_MS = 200;
const APP_USER_MODEL_ID = "dev.chorus.desktop";

export interface StartDesktopAppOptions {
  config?: DesktopConfig;
  preloadPath?: string;
  platform?: NodeJS.Platform;
  windowStateStore?: WindowStateStore;
  supervisor?: ServerSupervisor;
  createWatcher?: (args: {
    port: number;
    sessionToken: string;
    isWindowFocused: () => boolean;
    notify: (payload: DesktopNotificationPayload) => void;
  }) => NotificationWatcher;
}

export interface DesktopAppHandle {
  shutdown(): Promise<void>;
}

export function createBrowserWindowOptions(
  state: WindowState,
  preloadPath: string,
  prefersDark = true,
): BrowserWindowConstructorOptions {
  return {
    title: DESKTOP_APP_NAME,
    backgroundColor: prefersDark ? WINDOW_BACKGROUND.dark : WINDOW_BACKGROUND.light,
    show: false,
    width: state.width,
    height: state.height,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
}

export async function startDesktopApp(
  electron: DesktopElectronApi,
  options: StartDesktopAppOptions = {},
): Promise<DesktopAppHandle | null> {
  if (!electron.app.requestSingleInstanceLock()) {
    electron.app.quit();
    return null;
  }

  const config = options.config ?? loadDesktopConfig();
  const platform = options.platform ?? process.platform;
  const preloadPath =
    options.preloadPath ?? join(dirname(fileURLToPath(import.meta.url)), "preload.cjs");
  const windowStateStore = options.windowStateStore ?? createWindowStateStore(config.dataDir);
  const supervisor =
    options.supervisor ??
    createServerSupervisor({
      ...config,
      isPackaged: electron.app.isPackaged === true,
      platform,
      onUnexpectedExit: ({ code, signal, stderr }) => {
        const reason = signal === null ? `exit code ${code ?? "unknown"}` : `signal ${signal}`;
        failDesktop(`The local server stopped (${reason}). Reopen Chorus to resume.`, stderr);
      },
    });
  const watcherFactory = options.createWatcher ?? createNotificationWatcher;

  let mainWindow: BrowserWindowLike | null = null;
  let startedServer: StartedServer | null = null;
  let watcher: NotificationWatcher | null = null;
  let tray: TrayHandle | null = null;
  let boundsTimer: ReturnType<typeof setTimeout> | null = null;
  let shuttingDown = false;
  let shutdownComplete = false;
  let serverFailed = false;

  function failDesktop(message: string, detail: string): void {
    if (shuttingDown || serverFailed) return;
    serverFailed = true;
    startedServer = null;
    electron.dialog?.showErrorBox?.(
      "Chorus server stopped",
      detail ? `${message}\n\n${detail}` : message,
    );
    electron.app.quit();
  }

  const clearBoundsTimer = (): void => {
    if (boundsTimer !== null) clearTimeout(boundsTimer);
    boundsTimer = null;
  };

  const persistWindowState = (win: BrowserWindowLike): void => {
    if (win.isDestroyed()) return;
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    windowStateStore.save({ ...bounds, maximized });
  };

  function openMainWindow(server: StartedServer): BrowserWindowLike {
    const displays = electron.screen.getAllDisplays().map((display) => display.workArea);
    const initialState = windowStateStore.load(displays);
    const win = new electron.BrowserWindow(
      createBrowserWindowOptions(
        initialState,
        preloadPath,
        electron.nativeTheme?.shouldUseDarkColors ?? true,
      ),
    );
    mainWindow = win;

    win.once("ready-to-show", () => {
      if (win.isDestroyed()) return;
      if (initialState.maximized) win.maximize();
      win.show();
    });

    const scheduleSave = (): void => {
      clearBoundsTimer();
      boundsTimer = setTimeout(() => {
        boundsTimer = null;
        persistWindowState(win);
      }, BOUNDS_SAVE_DEBOUNCE_MS);
      boundsTimer.unref?.();
    };
    const saveNow = (): void => {
      clearBoundsTimer();
      persistWindowState(win);
    };

    win.on("resize", scheduleSave);
    win.on("move", scheduleSave);
    win.on("maximize", saveNow);
    win.on("unmaximize", saveNow);
    win.on("close", saveNow);
    win.on("closed", () => {
      clearBoundsTimer();
      if (mainWindow === win) mainWindow = null;
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (decideNavigationAction(url, server.origin) === "open-external") {
        void electron.shell.openExternal(url);
      }
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (event, url) => {
      const action = decideNavigationAction(url, server.origin);
      if (action === "allow") return;
      event.preventDefault();
      if (action === "open-external") void electron.shell.openExternal(url);
    });
    win.webContents.on("will-attach-webview", (event) => event.preventDefault());

    void win.loadURL(buildLaunchUrl(server.port, config.sessionToken)).catch(() => {
      failDesktop(
        "Chorus could not load its workspace. Rebuild the web app and reopen Chorus.",
        "",
      );
    });
    return win;
  }

  function focusMainWindow(): BrowserWindowLike | null {
    if ((mainWindow === null || mainWindow.isDestroyed()) && startedServer !== null) {
      openMainWindow(startedServer);
    }
    if (mainWindow === null || mainWindow.isDestroyed()) return null;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }

  function navigateToRoute(route: string): void {
    const win = focusMainWindow();
    if (win === null || startedServer === null) return;
    win.webContents.send(DESKTOP_NAVIGATE_CHANNEL, route);
    void win.loadURL(buildRouteUrl(startedServer.port, route, config.sessionToken)).catch(() => {
      if (!win.isDestroyed()) process.stderr.write("Chorus navigation was interrupted.\n");
    });
  }

  function triggerNewThread(): void {
    const win = focusMainWindow();
    if (win === null) return;
    win.webContents.send(DESKTOP_NAVIGATE_CHANNEL, "/new-thread");
    const modifier = platform === "darwin" ? "meta" : "control";
    win.webContents.sendInputEvent?.({ type: "keyDown", keyCode: "N", modifiers: [modifier] });
    win.webContents.sendInputEvent?.({ type: "keyUp", keyCode: "N", modifiers: [modifier] });
  }

  async function shutdown(): Promise<void> {
    clearBoundsTimer();
    watcher?.stop();
    watcher = null;
    tray?.destroy();
    tray = null;
    await supervisor.stop();
  }

  electron.app.on("second-instance", () => void focusMainWindow());
  electron.app.on("window-all-closed", () => {
    if (tray === null && platform !== "darwin") electron.app.quit();
  });
  electron.app.on("activate", () => {
    if (startedServer !== null) focusMainWindow();
  });
  electron.app.on("before-quit", (event) => {
    if (shutdownComplete) return;
    if (
      !shuttingDown &&
      !serverFailed &&
      config.quitMode === "confirm" &&
      electron.dialog?.showMessageBoxSync
    ) {
      const choice = electron.dialog.showMessageBoxSync({
        type: "question",
        buttons: ["Quit Chorus", "Cancel"],
        defaultId: 0,
        cancelId: 1,
        title: DESKTOP_APP_NAME,
        message: "Quit Chorus and stop the local server?",
      });
      if (choice !== 0) {
        event.preventDefault();
        return;
      }
    }
    event.preventDefault();
    if (!shuttingDown) {
      shuttingDown = true;
      void shutdown().finally(() => {
        shutdownComplete = true;
        electron.app.quit();
      });
    }
  });

  if (platform === "win32") electron.app.setAppUserModelId?.(APP_USER_MODEL_ID);
  await electron.app.whenReady();

  try {
    startedServer = await supervisor.start();
  } catch (error) {
    electron.dialog?.showErrorBox?.("Chorus failed to start", formatError(error));
    electron.app.quit();
    throw error;
  }

  openMainWindow(startedServer);
  tray = createTrayIcon(
    electron,
    [join(config.webDir, "icon-192.png"), resolve(config.webDir, "..", "public", "icon-192.png")],
    {
      onShow: () => void focusMainWindow(),
      onNewThread: triggerNewThread,
      onSettings: () => navigateToRoute("/settings"),
      onQuit: () => electron.app.quit(),
    },
  );

  watcher = watcherFactory({
    port: startedServer.port,
    sessionToken: config.sessionToken,
    isWindowFocused: () =>
      mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isFocused(),
    notify: (payload) => {
      if (!electron.Notification.isSupported()) return;
      const notification = new electron.Notification({ title: payload.title, body: payload.body });
      notification.on("click", () => navigateToRoute(payload.route));
      notification.show();
    },
  });
  watcher.start();
  return { shutdown };
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (typeof process.versions.electron === "string") {
  void loadElectronRuntime()
    .then((electron) => startDesktopApp(electron))
    .catch((error: unknown) => {
      process.stderr.write(`Chorus desktop failed to start: ${formatError(error)}\n`);
      process.exitCode = 1;
    });
}
