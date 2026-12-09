export function platformModifier(): "Control" | "Meta" {
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "Meta" : "Control";
}

/**
 * The page runs in a desktop window rather than a browser tab: the Electron app, the Tauri shell
 * (a WebView2 host, which exposes `window.chrome.webview`), or an installed standalone window.
 */
export function isDesktopShell(): boolean {
  if (typeof navigator === "undefined") return false;
  if (/\bElectron\//i.test(navigator.userAgent)) return true;
  if (typeof window === "undefined") return false;
  const host = (window as { chrome?: { webview?: unknown } }).chrome;
  if (host?.webview !== undefined) return true;
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches
  );
}

export function newThreadBinding(): "Mod+N" | "Mod+Alt+N" {
  return isDesktopShell() ? "Mod+N" : "Mod+Alt+N";
}

/**
 * Whether a React key event came from inside its own handler element. React
 * bubbles synthetic events through the component tree, so a dialog or menu
 * portaled to the body still reaches handlers on its React ancestors; those
 * handlers must ignore it. A handler that itself lives inside a dialog still
 * accepts the dialog's own events.
 */
export function isOwnKeyEvent(event: { currentTarget: EventTarget; target: EventTarget }): boolean {
  const { currentTarget, target } = event;
  if (!(currentTarget instanceof Element) || !(target instanceof Element)) return false;
  if (!currentTarget.contains(target)) return false;
  const dialog = target.closest("dialog");
  return dialog === null || dialog.contains(currentTarget);
}
