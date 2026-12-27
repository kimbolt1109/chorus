import { spawn } from "node:child_process";

import { systemProgram } from "./systemPrograms.js";

export interface OpenInBrowserDeps {
  readonly platform?: NodeJS.Platform;
  readonly spawnFn?: typeof spawn;
}

/** The address in its encoded form when it is one for a browser, otherwise null. */
function webAddress(url: string): string | null {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  return parsed?.protocol === "https:" || parsed?.protocol === "http:" ? parsed.href : null;
}

/**
 * Opens a web address in the owner's browser; false when it is something else. Addresses can come
 * from a pull request, so no shell may read them: cmd.exe would run what follows an `&`.
 */
export function openInBrowser(
  url: string,
  env: NodeJS.ProcessEnv,
  deps: OpenInBrowserDeps = {},
): boolean {
  const address = webAddress(url);
  if (address === null) return false;
  const platform = deps.platform ?? process.platform;
  const [command, args] =
    platform === "win32"
      ? [systemProgram("rundll32", env), ["url.dll,FileProtocolHandler", address]]
      : [platform === "darwin" ? "open" : "xdg-open", [address]];
  // No `windowsHide`: rundll32 has no console to hide, and hands the option on to the browser.
  (deps.spawnFn ?? spawn)(command, args, { detached: true, stdio: "ignore" }).unref();
  return true;
}
