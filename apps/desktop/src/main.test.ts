import { EventEmitter } from "node:events";

import type {
  BrowserWindowConstructorOptions,
  MenuItemConstructorOptions,
  NativeImage,
} from "electron";
import { describe, expect, it, vi } from "vitest";

import type { DesktopConfig } from "./config.js";
import type { DesktopElectronApi } from "./electronRuntime.js";
import { createBrowserWindowOptions, DESKTOP_APP_NAME, startDesktopApp } from "./main.js";
import { DESKTOP_NAVIGATE_CHANNEL } from "./navigationPolicy.js";
import type { DesktopNotificationPayload } from "./notificationWatcher.js";
import type { ServerSupervisor } from "./serverSupervisor.js";
import { createWindowStateStore } from "./windowState.js";

function makeConfig(overrides: Partial<DesktopConfig> = {}): DesktopConfig {
  return {
    dataDir: "C:/chorus-data",
    serverEntry: "C:/chorus/apps/server/dist/index.js",
    webDir: "C:/chorus/apps/web/dist",
    logLevel: "info",
    port: 0,
    quitMode: "direct",
    sessionToken: "launch-secret-token",
    env: {},
    ...overrides,
  };
}

function createFakeElectron(gotLock = true) {
  const appEmitter = new EventEmitter();
  const winEmitter = new EventEmitter();
  const webContentsEmitter = new EventEmitter();
  let windowOpenHandler: ((details: { url: string }) => { action: "deny" }) | null = null;
  let capturedWindowOptions: BrowserWindowConstructorOptions | null = null;
  let capturedMenuTemplate: MenuItemConstructorOptions[] = [];
  const notifications: Array<{ emitter: EventEmitter; show: ReturnType<typeof vi.fn> }> = [];
  const quit = vi.fn();
  const openExternal = vi.fn(async () => {});
  const loadURL = vi.fn(async () => {});
  const show = vi.fn();
  const focus = vi.fn();
  const restore = vi.fn();
  const webSend = vi.fn();
  const sendInputEvent = vi.fn();
  const trayDestroy = vi.fn();
  let minimized = false;
  let maximized = false;

  class FakeWindow {
    readonly webContents = {
      setWindowOpenHandler: (handler: (details: { url: string }) => { action: "deny" }) => {
        windowOpenHandler = handler;
      },
      on: webContentsEmitter.on.bind(webContentsEmitter),
      send: webSend,
      sendInputEvent,
    };
    constructor(winOpts: BrowserWindowConstructorOptions) {
      capturedWindowOptions = winOpts;
    }
    loadURL = loadURL;
    show = show;
    focus = focus;
    restore = restore;
    maximize = vi.fn();
    isMinimized = () => minimized;
    isMaximized = () => maximized;
    isFocused = () => false;
    isDestroyed = () => false;
    getBounds = () => ({ x: 120, y: 80, width: 1280, height: 820 });
    getNormalBounds = () => ({ x: 100, y: 60, width: 1200, height: 800 });
    once = winEmitter.once.bind(winEmitter);
    on = winEmitter.on.bind(winEmitter);
  }

  class FakeNotification {
    private readonly emitter = new EventEmitter();
    readonly show = vi.fn();
    constructor() {
      notifications.push({ emitter: this.emitter, show: this.show });
    }
    static isSupported(): boolean {
      return true;
    }
    on(event: "click", listener: () => void) {
      this.emitter.on(event, listener);
      return this;
    }
  }

  class FakeTray {
    setToolTip = vi.fn();
    setContextMenu = vi.fn();
    on = vi.fn();
    destroy = trayDestroy;
  }

  const fakeImage = { isEmpty: () => false, resize: () => fakeImage } as unknown as NativeImage;
  const electron: DesktopElectronApi = {
    app: {
      isPackaged: false,
      requestSingleInstanceLock: () => gotLock,
      whenReady: async () => {},
      quit,
      setAppUserModelId: vi.fn(),
      on: appEmitter.on.bind(appEmitter) as DesktopElectronApi["app"]["on"],
    },
    BrowserWindow: FakeWindow as unknown as DesktopElectronApi["BrowserWindow"],
    Notification: FakeNotification as unknown as DesktopElectronApi["Notification"],
    Tray: FakeTray as unknown as DesktopElectronApi["Tray"],
    Menu: {
      buildFromTemplate: (template) => {
        capturedMenuTemplate = template;
        return { template };
      },
    },
    nativeImage: { createFromPath: () => fakeImage, createFromDataURL: () => fakeImage },
    screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] },
    shell: { openExternal },
    fileExists: () => false,
  };

  return {
    electron,
    appEmitter,
    winEmitter,
    webContentsEmitter,
    notifications,
    quit,
    openExternal,
    loadURL,
    show,
    focus,
    restore,
    webSend,
    sendInputEvent,
    trayDestroy,
    getWindowOpenHandler: () => windowOpenHandler,
    getWindowOptions: () => capturedWindowOptions,
    getMenuTemplate: () => capturedMenuTemplate,
    setMinimized: (value: boolean) => {
      minimized = value;
    },
    setMaximized: (value: boolean) => {
      maximized = value;
    },
  };
}

describe("desktop main composition root", () => {
  it("exports Chorus app name and enforces hardened BrowserWindow options", () => {
    expect(DESKTOP_APP_NAME).toBe("Chorus");
    const opts = createBrowserWindowOptions(
      { width: 1440, height: 900, x: 20, y: 30, maximized: false },
      "C:/dist/preload.cjs",
    );
    expect(opts.title).toBe("Chorus");
    expect(opts.backgroundColor).toBe("#141622");
    expect(
      createBrowserWindowOptions(
        { width: 1440, height: 900, maximized: false },
        "C:/dist/preload.cjs",
        false,
      ).backgroundColor,
    ).toBe("#e6eefc");
    expect(opts.show).toBe(false);
    expect(opts.webPreferences).toEqual({
      preload: "C:/dist/preload.cjs",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });
  });

  it("quits immediately when single-instance lock is not acquired", async () => {
    const fake = createFakeElectron(false);
    const startSpy = vi.fn();
    const supervisor: ServerSupervisor = {
      start: startSpy,
      stop: vi.fn(async () => {}),
      isRunning: () => false,
      port: () => null,
    };

    expect(await startDesktopApp(fake.electron, { config: makeConfig(), supervisor })).toBeNull();
    expect(fake.quit).toHaveBeenCalledTimes(1);
    expect(startSpy).not.toHaveBeenCalled();
  });

  it("wires server startup, navigation policy, tray, notifications, bounds, and graceful quit", async () => {
    const fake = createFakeElectron(true);
    const files = new Map<string, string>();
    const windowStateStore = createWindowStateStore("C:/chorus-data", {
      read: (p) => files.get(p) ?? null,
      write: (p, c) => {
        files.set(p, c);
      },
    });
    const stopServer = vi.fn(async () => {});
    const supervisor: ServerSupervisor = {
      start: vi.fn(async () => ({ port: 45555, origin: "http://127.0.0.1:45555", pid: 1234 })),
      stop: stopServer,
      isRunning: () => true,
      port: () => 45555,
    };
    let triggerNotification: ((payload: DesktopNotificationPayload) => void) | null = null;
    const stopWatcher = vi.fn();

    await startDesktopApp(fake.electron, {
      config: makeConfig(),
      preloadPath: "C:/dist/preload.cjs",
      platform: "win32",
      windowStateStore,
      supervisor,
      createWatcher: ({ notify }) => {
        triggerNotification = notify;
        return { start: vi.fn(), stop: stopWatcher };
      },
    });

    expect(fake.getWindowOptions()?.show).toBe(false);
    expect(fake.loadURL).toHaveBeenCalledWith("http://127.0.0.1:45555/#token=launch-secret-token");
    expect(fake.show).not.toHaveBeenCalled();
    fake.winEmitter.emit("ready-to-show");
    expect(fake.show).toHaveBeenCalledTimes(1);

    const openHandler = fake.getWindowOpenHandler()!;
    expect(openHandler({ url: "https://github.com/chorus" })).toEqual({ action: "deny" });
    expect(fake.openExternal).toHaveBeenCalledWith("https://github.com/chorus");
    expect(openHandler({ url: "file:///C:/Windows/win.ini" })).toEqual({ action: "deny" });
    expect(fake.openExternal).toHaveBeenCalledTimes(1);

    const internalEvent = { preventDefault: vi.fn() };
    fake.webContentsEmitter.emit("will-navigate", internalEvent, "http://127.0.0.1:45555/settings");
    expect(internalEvent.preventDefault).not.toHaveBeenCalled();

    const externalEvent = { preventDefault: vi.fn() };
    fake.webContentsEmitter.emit("will-navigate", externalEvent, "https://docs.example.com");
    expect(externalEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(fake.openExternal).toHaveBeenCalledWith("https://docs.example.com");

    const unsafeEvent = { preventDefault: vi.fn() };
    fake.webContentsEmitter.emit("will-navigate", unsafeEvent, "javascript:alert(1)");
    expect(unsafeEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(fake.openExternal).toHaveBeenCalledTimes(2);

    fake.setMinimized(true);
    fake.appEmitter.emit("second-instance");
    expect(fake.restore).toHaveBeenCalledTimes(1);
    expect(fake.focus).toHaveBeenCalledTimes(1);

    triggerNotification!({
      title: "Chorus — Approval needed",
      body: "Approve deploy",
      route: "/t/thread-9",
    });
    expect(fake.notifications[0]?.show).toHaveBeenCalledTimes(1);
    fake.notifications[0]?.emitter.emit("click");
    expect(fake.webSend).toHaveBeenCalledWith(DESKTOP_NAVIGATE_CHANNEL, "/t/thread-9");
    expect(fake.loadURL).toHaveBeenCalledWith(
      "http://127.0.0.1:45555/t/thread-9#token=launch-secret-token",
    );

    const newThreadItem = fake.getMenuTemplate().find((item) => item.label === "New thread");
    newThreadItem?.click?.(undefined as never, undefined as never, undefined as never);
    expect(fake.webSend).toHaveBeenCalledWith(DESKTOP_NAVIGATE_CHANNEL, "/new-thread");
    expect(fake.sendInputEvent).toHaveBeenCalledWith({
      type: "keyDown",
      keyCode: "N",
      modifiers: ["control"],
    });

    fake.setMaximized(true);
    fake.winEmitter.emit("close");
    expect(windowStateStore.load()).toEqual({
      width: 1200,
      height: 800,
      x: 100,
      y: 60,
      maximized: true,
    });

    const quitEvent = { preventDefault: vi.fn() };
    fake.appEmitter.emit("before-quit", quitEvent);
    expect(quitEvent.preventDefault).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(fake.quit).toHaveBeenCalledTimes(1));
    expect(stopWatcher).toHaveBeenCalledTimes(1);
    expect(fake.trayDestroy).toHaveBeenCalledTimes(1);
    expect(stopServer).toHaveBeenCalledTimes(1);
  });
});
